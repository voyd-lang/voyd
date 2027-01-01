//! WebAuthn credentials for discoverable sign-in, MFA and fresh verification.
//! Only JSON public-key options leave the service. The matching verifier state
//! and the authority to use it live in the private, expiring ceremony record.

use crate::{Context, Tx, User, digest, err, limited, mfa, ok, random_id};
use anyhow::Result;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use webauthn_rs::prelude::{
    DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Url, Uuid, Webauthn, WebauthnBuilder,
};

const TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const CEREMONIES: &str = "passkey_ceremonies";

#[derive(Serialize, Deserialize)]
struct Credential {
    user_id: String,
    handle: Uuid,
    factor_id: String,
    label: String,
    created_at_ms: i64,
    revision: String,
    key: Passkey,
}

#[derive(Serialize, Deserialize)]
struct Ceremony {
    id: String,
    expires_at_ms: i64,
    operation: Operation,
}

#[derive(Serialize, Deserialize)]
enum Operation {
    Enroll {
        state: PasskeyRegistration,
        permit: mfa::Permit,
        handle: Uuid,
        label: String,
    },
    Authenticate {
        state: DiscoverableAuthentication,
        // None is username-less sign-in. A second factor must authenticate
        // the account bound to the server's original MFA challenge.
        permit: Option<mfa::Permit>,
    },
}

pub(crate) fn handle(ctx: &mut Context, action: &str, body: &Value) -> Result<Value> {
    let Some(rp) = relying_party(ctx) else {
        return Ok(err("Unsupported"));
    };
    if action == "passkey_start" {
        if !ctx.rate_limit("passkey_start", &ctx.binding, 20, 60_000)? {
            return Ok(limited(60));
        }
        return ctx.db.clone().write(|tx| start(ctx, tx, &rp, body));
    }

    // Take the exact pending ceremony once before doing expensive work.
    // A retry, including a concurrent one, must get a new challenge.
    let ceremony = ctx.db.write(|tx| {
        let Some(pending) = tx.get::<Ceremony>(CEREMONIES, &ctx.binding)? else {
            return Ok(None);
        };
        if Some(pending.id.as_str()) != body["ceremony_id"].as_str() {
            return Ok(None);
        }
        tx.delete(CEREMONIES, &ctx.binding)?;
        if pending.expires_at_ms <= ctx.now {
            return Ok(None);
        }
        // Reject cancelled flows before verification and recovery-code
        // hashing. The commit rechecks authorization for concurrent changes.
        let permit = match &pending.operation {
            Operation::Enroll { permit, .. } => Some(permit),
            Operation::Authenticate { permit, .. } => permit.as_ref(),
        };
        if let Some(permit) = permit
            && !mfa::permit_active(ctx, tx, permit)?
        {
            return Ok(None);
        }
        Ok(Some(pending))
    })?;
    let Some(ceremony) = ceremony else {
        return Ok(err("ExpiredChallenge"));
    };
    let response = &body["credential"];
    match (action, ceremony.operation) {
        (
            "enroll_passkey",
            Operation::Enroll {
                state,
                permit,
                handle,
                label,
            },
        ) => {
            let Ok(reg) = RegisterPublicKeyCredential::deserialize(response) else {
                return Ok(err("InvalidCredentials"));
            };
            if reg.type_ != "public-key" || !same_origin(&reg.response.client_data_json) {
                return Ok(err("InvalidCredentials"));
            }
            let Ok(key) = rp.finish_passkey_registration(&reg, &state) else {
                return Ok(err("InvalidCredentials"));
            };
            if key.cred_id().is_empty()
                || key.cred_id() != &reg.raw_id
                || reg.id != URL_SAFE_NO_PAD.encode(&reg.raw_id)
            {
                return Ok(err("InvalidCredentials"));
            }
            let credential = Credential {
                user_id: permit.user_id.clone(),
                factor_id: random_id(),
                label,
                created_at_ms: ctx.now,
                handle,
                revision: random_id(),
                key,
            };
            enroll(ctx, &permit, &credential)
        }
        (
            "sign_in_with_passkey",
            Operation::Authenticate {
                state,
                permit: None,
            },
        ) => authenticate(ctx, &rp, state, None, response),
        (
            "verify_passkey",
            Operation::Authenticate {
                state,
                permit: Some(permit),
            },
        ) => authenticate(ctx, &rp, state, Some(permit), response),
        _ => Ok(err("ExpiredChallenge")),
    }
}

pub(crate) fn enabled(ctx: &Context) -> bool {
    relying_party(ctx).is_some()
}

// The configured origin is trusted host configuration. Never derive it
// from an incoming Host, forwarded header, request body or redirect URL.
fn relying_party(ctx: &Context) -> Option<Webauthn> {
    if ctx.config.get("passkeys").is_some_and(|v| v != true) {
        return None;
    }
    let origin = Url::parse(ctx.config["origin"].as_str()?).ok()?;
    let domain = origin.domain()?;
    if origin.scheme() != "https" && !(origin.scheme() == "http" && domain == "localhost") {
        return None;
    }
    WebauthnBuilder::new(domain, &origin)
        .ok()?
        .timeout(TIMEOUT)
        .build()
        .ok()
}

// The library verifies the signed origin. Disallow third-party embedding
// explicitly for both registration and authentication.
fn same_origin(client_data: &[u8]) -> bool {
    serde_json::from_slice::<Value>(client_data).is_ok_and(|v| {
        v.get("crossOrigin").is_none_or(|cross| cross == false) && v.get("topOrigin").is_none()
    })
}

fn start(ctx: &mut Context, tx: &mut Tx, rp: &Webauthn, body: &Value) -> Result<Value> {
    let (public_key, operation) = match body["purpose"].as_str() {
        Some("enroll_passkey") => {
            let label = body["label"].as_str().unwrap_or_default().trim();
            if label.is_empty() || label.len() > 128 || label.chars().any(char::is_control) {
                return Ok(err("Forbidden"));
            }
            let permit = match mfa::enroll_permit(ctx, tx)? {
                Ok(permit) => permit,
                Err(reply) => return Ok(reply),
            };
            let id = &permit.user_id;
            let Some(user) = tx.get::<User>("users", id)? else {
                return Ok(err("SessionExpired"));
            };
            let keys = credentials(tx, id)?;
            let handle = match tx.get::<Uuid>("passkey_handles", id)? {
                Some(handle) => handle,
                None => {
                    let handle = Uuid::new_v4();
                    tx.put("passkey_handles", id, &handle)?;
                    handle
                }
            };
            let name = user.email.as_deref().unwrap_or(id);
            let exclude = keys.iter().map(|key| key.key.cred_id().clone()).collect();
            let (options, state) =
                rp.start_passkey_registration(handle, name, name, Some(exclude))?;
            let mut options = serde_json::to_value(options.public_key)?;
            // Prefer discoverable credentials for username-less sign-in.
            // Non-resident security keys can still be used for MFA.
            options["authenticatorSelection"]["residentKey"] = json!("preferred");
            (
                options,
                Operation::Enroll {
                    state,
                    permit,
                    handle,
                    label: label.to_owned(),
                },
            )
        }
        Some("sign_in_with_passkey") => {
            let (options, state) = rp.start_discoverable_authentication()?;
            (
                serde_json::to_value(options.public_key)?,
                Operation::Authenticate {
                    state,
                    permit: None,
                },
            )
        }
        Some("verify_passkey") => {
            let Some(challenge) = body["challenge_id"].as_str() else {
                return Ok(err("ExpiredChallenge"));
            };
            let permit = match mfa::verify_permit(ctx, tx, challenge)? {
                Ok(permit) => permit,
                Err(reply) => return Ok(reply),
            };
            let keys = credentials(tx, &permit.user_id)?;
            if keys.is_empty() {
                return Ok(err("Forbidden"));
            }
            let (options, state) = rp.start_discoverable_authentication()?;
            let mut options = serde_json::to_value(options.public_key)?;
            // Load the current key and counter when the assertion arrives.
            // Avoid retaining a stale snapshot of the user's keys in state.
            let allowed = keys.iter().map(
                |key| json!({"type":"public-key","id":URL_SAFE_NO_PAD.encode(key.key.cred_id())}),
            );
            options["allowCredentials"] = Value::Array(allowed.collect());
            (
                options,
                Operation::Authenticate {
                    state,
                    permit: Some(permit),
                },
            )
        }
        _ => return Ok(err("Unsupported")),
    };
    let pending = Ceremony {
        id: random_id(),
        expires_at_ms: ctx.now + TIMEOUT.as_millis() as i64,
        operation,
    };
    tx.put_expiring(CEREMONIES, &ctx.binding, &pending, pending.expires_at_ms)?;
    Ok(ok(
        json!({"ceremony_id":pending.id, "publicKey":public_key}),
    ))
}

// WebAuthn IDs can exceed an LMDB key. Index a bounded digest and compare
// the full credential ID before accepting an assertion.
fn index_key(id: &[u8]) -> String {
    digest(&URL_SAFE_NO_PAD.encode(id))
}

fn enroll(ctx: &mut Context, permit: &mfa::Permit, credential: &Credential) -> Result<Value> {
    let id = &permit.user_id;
    let codes = mfa::recovery_codes()?;
    let reply = ctx.db.clone().write(|tx| {
        if !mfa::permit_active(ctx, tx, permit)? {
            return Ok(err("ExpiredChallenge"));
        }
        let index = index_key(credential.key.cred_id());
        if tx.get::<String>("passkey_index", &index)?.is_some() {
            return Ok(err("Conflict"));
        }
        let record = format!("{id}:{}", credential.factor_id);
        tx.put("passkeys", &record, credential)?;
        tx.put("passkey_index", &index, &record)?;
        mfa::finish_enrollment(ctx, tx, permit, &codes)
    })?;
    if reply["$variant"] == "Ok" {
        mfa::notify(ctx, id)?;
    }
    Ok(reply)
}

fn authenticate(
    ctx: &mut Context,
    rp: &Webauthn,
    state: DiscoverableAuthentication,
    permit: Option<mfa::Permit>,
    response: &Value,
) -> Result<Value> {
    let Ok(assertion) = PublicKeyCredential::deserialize(response) else {
        return Ok(err("InvalidCredentials"));
    };
    if assertion.type_ != "public-key"
        || !same_origin(&assertion.response.client_data_json)
        || assertion.id != URL_SAFE_NO_PAD.encode(&assertion.raw_id)
    {
        return Ok(err("InvalidCredentials"));
    }
    let entry = ctx.db.read(|tx| {
        let Some(record) = tx.get::<String>("passkey_index", &index_key(&assertion.raw_id))? else {
            return Ok(None);
        };
        Ok(tx
            .get::<Credential>("passkeys", &record)?
            .map(|key| (record, key)))
    })?;
    let Some((record, mut saved)) = entry else {
        return Ok(err("InvalidCredentials"));
    };
    if permit.as_ref().is_some_and(|p| p.user_id != saved.user_id)
        || match assertion.get_user_unique_id() {
            Some(handle) => handle != saved.handle.as_bytes(),
            None => permit.is_none(),
        }
    {
        return Ok(err("InvalidCredentials"));
    }
    // The library checks the challenge, RP, origin, ID, presence, user
    // verification, signature and monotonic device counter where present.
    let Ok(result) = rp.finish_discoverable_authentication_v2(&assertion, state, &saved.key) else {
        return Ok(err("InvalidCredentials"));
    };
    if !result.user_verified() {
        return Ok(err("InvalidCredentials"));
    }
    ctx.db.clone().write(|tx| {
        // Check for revocation or another successful assertion while the
        // signature was verified without holding an LMDB write transaction.
        let current = tx.get::<Credential>("passkeys", &record)?;
        if !current.is_some_and(|c| c.revision == saved.revision)
            || tx.get::<User>("users", &saved.user_id)?.is_none()
        {
            return Ok(err("InvalidCredentials"));
        }
        if let Some(permit) = &permit
            && !mfa::permit_active(ctx, tx, permit)?
        {
            return Ok(err("ExpiredChallenge"));
        }
        if saved.key.update_credential(&result) == Some(true) {
            saved.revision = random_id();
            tx.put("passkeys", &record, &saved)?;
        }
        match permit {
            Some(permit) => mfa::finish_verification(ctx, tx, &permit),
            None => ctx.finish_primary(tx, &saved.user_id, true),
        }
    })
}

fn credentials(tx: &Tx, user_id: &str) -> Result<Vec<Credential>> {
    Ok(tx
        .list::<Credential>("passkeys", &format!("{user_id}:"))?
        .into_iter()
        .map(|(_, key)| key)
        .collect())
}

pub(crate) fn factors(tx: &Tx, user_id: &str) -> Result<Vec<Value>> {
    Ok(credentials(tx, user_id)?
        .into_iter()
        .map(|key| {
            json!({
                "id":key.factor_id, "kind":{"$variant":"Passkey"}, "label":key.label,
                "created_at_ms":key.created_at_ms.to_string()
            })
        })
        .collect())
}

pub(crate) fn remove(tx: &mut Tx, user_id: &str, id: &str) -> Result<bool> {
    let record = format!("{user_id}:{id}");
    let Some(key) = tx.get::<Credential>("passkeys", &record)? else {
        return Ok(false);
    };
    tx.delete("passkey_index", &index_key(key.key.cred_id()))?;
    tx.delete("passkeys", &record)?;
    Ok(true)
}

#[cfg(test)]
mod tests;
