//! Mailbox proof and local credentials. Hashing, mail delivery and provider
//! calls stay outside LMDB transactions. A password snapshot is always checked
//! again inside the transaction which acts on the proof.
mod mail;
pub(crate) mod password;

use crate::{
    Context, Tx, User, digest, err, field, limited, mfa, ok, random_id, revoke_all, token,
};
use anyhow::Result;
use email_address::{EmailAddress, Options};
use hmac::{Hmac, Mac};
use rand::{Rng, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;

const WINDOW: i64 = 10 * 60 * 1000;
const TABLE: &str = "mail_challenges";
const VERIFY_BY_USER: &str = "email_by_user";
const VERIFY_BY_FLOW: &str = "email_by_flow";
const CHANGE: &str = "auth.change_password";

pub(crate) fn handle(ctx: &mut Context, action: &str, body: &Value) -> Result<Value> {
    match action {
        "begin_sign_up" => begin(ctx, body, Purpose::Signup),
        "request_password_reset" => begin(ctx, body, Purpose::Reset),
        "complete_sign_up" => redeem(ctx, body, Purpose::Signup),
        "reset_password" => redeem(ctx, body, Purpose::Reset),
        "verify_email" => redeem(ctx, body, Purpose::Verify),
        "sign_in" => authenticate(ctx, body, false),
        "reauthenticate" => authenticate(ctx, body, true),
        "change_password" => change(ctx, body),
        _ => Ok(err("Unsupported")),
    }
}

// One explicit application policy for local and federated identity. The exact
// same address is used for delivery, lookup, uniqueness and throttling.
pub(crate) fn normalize_email(input: &str) -> Option<String> {
    if input.len() > 254 || !input.bytes().all(|c| c.is_ascii_graphic() && c != b'"') {
        return None;
    }
    let options = Options::default()
        .without_display_text()
        .without_domain_literal()
        .with_minimum_sub_domains(2);
    EmailAddress::parse_with_options(input, options).ok()?;
    Some(input.to_ascii_lowercase())
}

pub(crate) fn notify(ctx: &Context, email: &str, event: &str) -> Result<()> {
    mail::deliver(ctx, json!({ "event":event, "to":email }))
}

// Only VerifyEmail follows primary proof. Index it for both local logout and
// revocation on another device without scanning other users' challenges.
pub(crate) fn cancel(ctx: &Context, tx: &mut Tx) -> Result<()> {
    let binding = &ctx.binding;
    if let Some((user, id)) = tx.get::<(String, String)>(VERIFY_BY_FLOW, binding)? {
        tx.delete(TABLE, &id)?;
        tx.delete(VERIFY_BY_USER, &format!("{user}:{binding}"))?;
        tx.delete(VERIFY_BY_FLOW, binding)?;
    }
    Ok(())
}

pub(crate) fn revoke(tx: &mut Tx, user_id: &str) -> Result<()> {
    let prefix = format!("{user_id}:");
    for (key, id) in tx.list::<String>(VERIFY_BY_USER, &prefix)? {
        tx.delete(TABLE, &id)?;
        tx.delete(VERIFY_BY_FLOW, &key[prefix.len()..])?;
        tx.delete(VERIFY_BY_USER, &key)?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, PartialEq, Copy, Clone)]
enum Purpose {
    Signup,
    Reset,
    Verify,
}

#[derive(Serialize, Deserialize)]
struct Challenge {
    purpose: Purpose,
    email: String,
    binding: String,
    expires: i64,
    attempts: u8,
    mac: [u8; 32],
    invitation: Option<String>,
    // A password change invalidates every older mailed proof, including reset
    // codes sent before another reset and any outstanding second login steps.
    credential: Option<Credential>,
    reauth_session: Option<String>,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Credential {
    user: String,
    fingerprint: String,
}

fn proof(ctx: &Context, id: &str, code: &str) -> Result<Hmac<Sha256>> {
    let key = field(&ctx.config, "secret")?;
    let mut mac = Hmac::new_from_slice(key.as_bytes())?;
    mac.update(b"voyd.auth.email.v1\0");
    mac.update(id.as_bytes());
    mac.update(b"\0");
    mac.update(code.as_bytes());
    Ok(mac)
}

fn lookup(tx: &Tx, email: &str) -> Result<Option<User>> {
    let Some(id) = tx.get::<String>("emails", email)? else {
        return Ok(None);
    };
    tx.get("users", &id)
}

fn version(user: &User) -> Option<Credential> {
    Some(Credential {
        user: user.id.clone(),
        fingerprint: digest(user.password_hash.as_deref()?),
    })
}

fn active_session(ctx: &Context, tx: &Tx, user_id: &str, expected: &str) -> Result<bool> {
    let Some(session) = &ctx.session else {
        return Ok(false);
    };
    Ok(session.id == expected && session.user_id == user_id && ctx.session_active(tx, session)?)
}

fn begin(ctx: &mut Context, body: &Value, purpose: Purpose) -> Result<Value> {
    let Some(email) = normalize_email(field(body, "email")?) else {
        return Ok(err("InvalidCredentials"));
    };
    if purpose == Purpose::Signup && !ctx.db.read(|tx| ctx.invite_allowed(tx, body))? {
        return Ok(err("RegistrationClosed"));
    }
    let invite = body["invitation"].as_str().map(digest);
    // Issue a challenge for every mailbox. There is no lookup-dependent branch
    // in the HTTP response, including for federated-only accounts.
    let credential = match purpose {
        Purpose::Reset => ctx
            .db
            .read(|tx| Ok(lookup(tx, &email)?.as_ref().and_then(version)))?,
        _ => None,
    };
    issue(ctx, purpose, email, credential, invite, None)
}

fn issue(
    ctx: &mut Context,
    purpose: Purpose,
    email: String,
    credential: Option<Credential>,
    invitation: Option<String>,
    reauth_session: Option<String>,
) -> Result<Value> {
    // A failure at the global gate must cap the number of records an attacker
    // can create by cycling addresses and pre-auth cookies.
    if !ctx.rate_limit("mail_service", "total", 300, WINDOW)?
        || !ctx.rate_limit("mail_client", &ctx.binding, 12, WINDOW)?
        || !ctx.rate_limit("mail", &email, 5, WINDOW)?
    {
        return Ok(limited(WINDOW / 1000));
    }
    let id = random_id();
    let code = format!("{:08}", OsRng.gen_range(0..100_000_000u32));
    let expires = ctx.now + WINDOW;
    let challenge = Challenge {
        email,
        purpose,
        invitation,
        credential,
        reauth_session,
        expires,
        attempts: 0,
        binding: ctx.binding.clone(),
        mac: proof(ctx, &id, &code)?.finalize().into_bytes().into(),
    };
    let denied = ctx.db.write(|tx| {
        if purpose == Purpose::Verify {
            let Some(credential) = &challenge.credential else {
                anyhow::bail!("Missing verified local credential");
            };
            if let Some(expected) = &challenge.reauth_session
                && !active_session(ctx, tx, &credential.user, expected)?
            {
                return Ok(Some(err("SessionExpired")));
            }
            let current = lookup(tx, &challenge.email)?.as_ref().and_then(version);
            if current != challenge.credential {
                return Ok(Some(err("InvalidCredentials")));
            }
            cancel(ctx, tx)?;
            tx.put_expiring(
                VERIFY_BY_FLOW,
                &ctx.binding,
                &(&credential.user, &id),
                expires,
            )?;
            let key = format!("{}:{}", credential.user, ctx.binding);
            tx.put_expiring(VERIFY_BY_USER, &key, &id, expires)?;
        }
        tx.put_expiring(TABLE, &id, &challenge, expires)?;
        Ok(None)
    })?;
    if let Some(error) = denied {
        return Ok(error);
    }
    let (event, value, response) = match purpose {
        Purpose::Signup => (
            "signup",
            code,
            json!({"id":id, "expires_at_ms":expires.to_string()}),
        ),
        Purpose::Reset => ("password_reset", format!("{id}.{code}"), json!({})),
        Purpose::Verify => (
            "verify_email",
            code,
            json!({"$variant":"VerifyEmail","challenge_id":id}),
        ),
    };
    let message =
        json!({"to":challenge.email, "event":event, "code":value, "expires_at_ms":expires});
    if mail::deliver(ctx, message).is_err() {
        ctx.db.write(|tx| tx.delete(TABLE, &id))?;
        return Ok(err("Unavailable"));
    }
    Ok(ok(response))
}

fn redeem(ctx: &mut Context, body: &Value, purpose: Purpose) -> Result<Value> {
    let provided = field(body, "code")?;
    let (id, code) = if purpose == Purpose::Reset {
        let Some(parts) = provided.split_once('.') else {
            return Ok(err("InvalidCode"));
        };
        parts
    } else {
        (field(body, "challenge_id")?, provided)
    };
    if !token(id) {
        return Ok(err("InvalidCode"));
    }
    let checked = ctx.db.write(|tx| {
        let Some(mut challenge) = tx.get::<Challenge>(TABLE, id)? else {
            return Ok(Err(err("ExpiredChallenge")));
        };
        if challenge.purpose != purpose
            || challenge.binding != ctx.binding
            || ctx.now >= challenge.expires
        {
            return Ok(Err(err("ExpiredChallenge")));
        }
        if code.len() != 8 || proof(ctx, id, code)?.verify_slice(&challenge.mac).is_err() {
            challenge.attempts += 1;
            if challenge.attempts >= 5 {
                tx.delete(TABLE, id)?;
            } else {
                tx.put_expiring(TABLE, id, &challenge, challenge.expires)?;
            }
            return Ok(Err(err("InvalidCode")));
        }
        Ok(Ok(challenge))
    })?;
    let challenge = match checked {
        Ok(challenge) => challenge,
        Err(reason) => return Ok(reason),
    };
    // Avoid exposing the hash function to arbitrary requests without mailbox
    // proof. A weak password may be corrected until this challenge expires.
    let email = &challenge.email;
    let hash = if purpose == Purpose::Verify {
        None
    } else {
        let Some(password) = password::prepare(field(body, "password")?)
            .filter(|password| password::allowed(password, email))
        else {
            return Ok(err("PasswordRejected"));
        };
        Some(password::hash(&password)?)
    };
    let result = ctx.db.clone().write(|tx| {
        // Race-safe redemption. Only one transaction may consume this proof.
        if tx.get::<Challenge>(TABLE, id)?.is_none() {
            return Ok(err("ExpiredChallenge"));
        }
        tx.delete(TABLE, id)?;
        let account = lookup(tx, email)?;
        if purpose == Purpose::Signup {
            let invitation = challenge.invitation.as_deref();
            if !ctx.invite_hash_allowed(tx, invitation)? {
                return Ok(err("RegistrationClosed"));
            }
            if account.is_some() {
                return Ok(err("Conflict"));
            }
            let user = User::new(Some(email.clone()), hash, ctx.now);
            ctx.consume_invite_hash(tx, invitation)?;
            tx.put("users", &user.id, &user)?;
            tx.put("emails", email, &user.id)?;
            return ctx.finish_primary(tx, &user.id, false);
        }
        let Some(mut user) = account else {
            return Ok(err("InvalidCode"));
        };
        if challenge.credential.is_none() || version(&user) != challenge.credential {
            return Ok(err("InvalidCode"));
        }
        if purpose == Purpose::Verify {
            if let Some(expected) = &challenge.reauth_session
                && !active_session(ctx, tx, &user.id, expected)?
            {
                return Ok(err("SessionExpired"));
            }
            return ctx.finish_primary(tx, &user.id, false);
        }
        user.password_hash = hash;
        tx.put("users", &user.id, &user)?;
        revoke_all(tx, &user.id)?;
        if ctx.session.as_ref().is_some_and(|s| s.user_id == user.id) {
            ctx.clear_session();
        }
        Ok(ok(json!({})))
    })?;
    if purpose == Purpose::Reset && result["$variant"] == "Ok" {
        // Committed password resets cannot be rolled back on a mail failure.
        let _ = notify(ctx, email, "password_changed");
    }
    Ok(result)
}

fn authenticate(ctx: &mut Context, body: &Value, reauth: bool) -> Result<Value> {
    if !ctx.rate_limit("password_client", &ctx.binding, 30, WINDOW)? {
        return Ok(limited(WINDOW / 1000));
    }
    let email = if reauth {
        let Some(session) = &ctx.session else {
            return Ok(err("SessionExpired"));
        };
        let user = ctx
            .db
            .read(|tx| tx.get::<User>("users", &session.user_id))?;
        user.and_then(|u| u.email)
    } else {
        mail::resolve(ctx, field(body, "identifier")?)?
    };
    let key = email
        .clone()
        .unwrap_or_else(|| digest(body["identifier"].as_str().unwrap_or_default()));
    if !ctx.rate_limit("password", &key, 10, WINDOW)? {
        return Ok(limited(WINDOW / 1000));
    }
    let account = match &email {
        Some(email) => ctx.db.read(|tx| lookup(tx, email))?,
        None => None,
    };
    let Some(password) = body["password"].as_str().and_then(password::prepare) else {
        return Ok(err("InvalidCredentials"));
    };
    if !password::verify(
        &password,
        account.as_ref().and_then(|u| u.password_hash.as_deref()),
    )? {
        return Ok(err("InvalidCredentials"));
    }
    let (Some(user), Some(email)) = (account, email) else {
        return Ok(err("InvalidCredentials"));
    };
    if ctx.config["verifyEmailOnSignIn"] == true {
        let session = if reauth {
            let Some(session) = &ctx.session else {
                return Ok(err("SessionExpired"));
            };
            Some(session.id.clone())
        } else {
            None
        };
        return issue(ctx, Purpose::Verify, email, version(&user), None, session);
    }
    ctx.db.clone().write(|tx| {
        if reauth {
            let Some(session) = &ctx.session else {
                return Ok(err("SessionExpired"));
            };
            if session.user_id != user.id || !ctx.session_active(tx, session)? {
                return Ok(err("SessionExpired"));
            }
        }
        let valid = lookup(tx, &email)?.is_some_and(|stored| {
            stored.id == user.id && stored.password_hash == user.password_hash
        });
        if !valid {
            return Ok(err("InvalidCredentials"));
        }
        ctx.finish_primary(tx, &user.id, false)
    })
}

fn change(ctx: &mut Context, body: &Value) -> Result<Value> {
    let Some(session) = ctx.session.clone() else {
        return Ok(err("SessionExpired"));
    };
    let user_id = &session.user_id;
    let Some(user) = ctx.db.read(|tx| tx.get::<User>("users", user_id))? else {
        return Ok(err("SessionExpired"));
    };
    let Some(email) = &user.email else {
        return Ok(err("InvalidCredentials"));
    };
    if !ctx.rate_limit("password", email, 10, WINDOW)? {
        return Ok(limited(WINDOW / 1000));
    }
    let Some(current) = password::prepare(field(body, "current")?) else {
        return Ok(err("InvalidCredentials"));
    };
    if !password::verify(&current, user.password_hash.as_deref())? {
        return Ok(err("InvalidCredentials"));
    }
    let Some(new) = password::prepare(field(body, "new_password")?)
        .filter(|p| p != &current && password::allowed(p, email))
    else {
        return Ok(err("PasswordRejected"));
    };
    let hash = password::hash(&new)?;
    let result = ctx.db.clone().write(|tx| {
        if !ctx.session_active(tx, &session)? {
            return Ok(err("SessionExpired"));
        }
        if mfa::has_factor(tx, user_id)?
            && (!ctx.fresh_mfa(&session) || session.action.as_deref() != Some(CHANGE))
        {
            return mfa::challenge(ctx, tx, user_id, Some(CHANGE.to_owned()));
        }
        if ctx.mfa_required && !ctx.fresh_mfa(&session) {
            return Ok(err("Forbidden"));
        }
        let Some(mut account) = tx.get::<User>("users", user_id)? else {
            return Ok(err("SessionExpired"));
        };
        if account.password_hash != user.password_hash {
            return Ok(err("InvalidCredentials"));
        }
        account.password_hash = Some(hash);
        tx.put("users", user_id, &account)?;
        revoke_all(tx, user_id)?;
        ctx.clear_session();
        Ok(ok(json!({})))
    })?;
    if result["$variant"] == "Ok" {
        let _ = notify(ctx, email, "password_changed");
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
