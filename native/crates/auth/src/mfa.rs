//! Shared second-factor policy for local and federated accounts.
mod flows;
mod recovery;
#[cfg(test)]
mod tests;
mod totp;

use crate::{Context, Tx, User, err, field, local, ok, passkeys, random_id, revoke_all};
use anyhow::{Result, ensure};
pub(crate) use flows::{
    Permit, cancel, challenge, enroll_permit, finish_verification, permit_active, revoke,
    verify_permit,
};
pub(crate) use recovery::{RecoveryCodes, recovery_codes};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const TOTP: &str = "totp";
const SETUP: &str = "totp_setup";
const WINDOW: i64 = 300_000;

pub(crate) fn handle(ctx: &mut Context, action: &str, body: &Value) -> Result<Value> {
    match action {
        "factors" => {
            let Some(s) = &ctx.session else {
                return Ok(err("SessionExpired"));
            };
            ctx.db.read(|tx| {
                if !ctx.session_active(tx, s)? {
                    return Ok(err("SessionExpired"));
                }
                Ok(ok(Value::Array(factor_list(tx, &s.user_id)?)))
            })
        }
        "begin_totp" => begin(ctx),
        "confirm_totp" => confirm(ctx, body),
        "verify_totp" => verify(ctx, body),
        "use_recovery_code" => recovery::consume(ctx, body),
        "regenerate_recovery_codes" => recovery::regenerate(ctx),
        "remove_factor" => remove(ctx, field(body, "id")?),
        _ => Ok(err("Unsupported")),
    }
}

fn limited() -> Value {
    crate::limited(WINDOW / 1000)
}

pub(crate) fn has_factor(tx: &Tx, user: &str) -> Result<bool> {
    Ok(!factor_list(tx, user)?.is_empty())
}

fn factor_list(tx: &Tx, user: &str) -> Result<Vec<Value>> {
    let mut result = passkeys::factors(tx, user)?;
    for (_, factor) in tx.list::<totp::Factor>(TOTP, &format!("{user}:"))? {
        result.push(json!({"id":factor.id, "kind":{"$variant":"Totp"},
             "label":"Authenticator", "created_at_ms":factor.created_at_ms.to_string()}));
    }
    Ok(result)
}

/// Credential changes are already committed when notifying the account. A mail
/// outage must not prevent delivery of one-time recovery codes to the user.
pub(crate) fn notify(ctx: &Context, user: &str) -> Result<()> {
    if let Some(email) = ctx
        .db
        .read(|tx| Ok(tx.get::<User>("users", user)?.and_then(|u| u.email)))?
        && local::notify(ctx, &email, "mfa_changed").is_err()
    {
        eprintln!("Authentication factor change notification failed");
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Setup {
    id: String,
    permit: Permit,
    factor: totp::Factor,
}

fn begin(ctx: &mut Context) -> Result<Value> {
    if !ctx.rate_limit("totp_begin", &ctx.binding, 10, WINDOW)? {
        return Ok(limited());
    }
    ctx.db.clone().write(|tx| {
        let permit = match enroll_permit(ctx, tx)? {
            Ok(permit) => permit,
            Err(e) => return Ok(e),
        };
        let (factor, uri) = totp::Factor::begin(ctx, &permit.user_id)?;
        let setup = Setup {
            id: random_id(),
            permit,
            factor,
        };
        tx.put_expiring(SETUP, &ctx.binding, &setup, setup.permit.expires)?;
        Ok(ok(json!({"setup_id":setup.id,"uri":uri})))
    })
}

fn confirm(ctx: &mut Context, body: &Value) -> Result<Value> {
    let id = field(body, "setup_id")?;
    let code = field(body, "code")?;
    let Some(mut setup) = ctx
        .db
        .read(|tx| tx.get::<Setup>(SETUP, &ctx.binding))?
        .filter(|setup| setup.id == id)
    else {
        return Ok(err("ExpiredChallenge"));
    };
    let p = &setup.permit;
    if !ctx.db.read(|tx| permit_active(ctx, tx, p))? {
        return Ok(err("ExpiredChallenge"));
    }
    if !ctx.rate_limit("totp_setup", &p.user_id, 6, WINDOW)? {
        return Ok(limited());
    }
    if !setup.factor.accept(ctx, &p.user_id, code)? {
        return Ok(err("InvalidCode"));
    }
    let codes = recovery_codes()?;
    let reply = ctx.db.clone().write(|tx| {
        if !permit_active(ctx, tx, p)?
            || !tx
                .get::<Setup>(SETUP, &ctx.binding)?
                .is_some_and(|s| s.id == id)
        {
            return Ok(err("ExpiredChallenge"));
        }
        let key = format!("{}:{}", p.user_id, setup.factor.id);
        tx.put(TOTP, &key, &setup.factor)?;
        finish_enrollment(ctx, tx, p, &codes)
    })?;
    if reply["$variant"] == "Ok" {
        notify(ctx, &p.user_id)?;
    }
    Ok(reply)
}

/// A passkey or TOTP must already be inserted in this transaction. A failure
/// must abort the entire transaction, including any pending credential changes.
pub(crate) fn finish_enrollment(
    ctx: &mut Context,
    tx: &mut Tx,
    p: &Permit,
    codes: &RecoveryCodes,
) -> Result<Value> {
    ensure!(
        permit_active(ctx, tx, p)? && p.kind != flows::Purpose::Login,
        "Expired enrollment"
    );
    if let flows::Purpose::Recover { replace } = &p.kind {
        for id in replace {
            delete(tx, &p.user_id, id)?;
        }
    }
    let count = factor_list(tx, &p.user_id)?.len();
    ensure!(
        (1..=flows::MAX_FACTORS).contains(&count),
        "Invalid number of enrolled factors"
    );
    codes.store(tx, &p.user_id)?;
    revoke_all(tx, &p.user_id)?;
    let result = ctx.issue_session(tx, &p.user_id, true, None)?;
    ensure!(
        result["$variant"] == "Ok",
        "Enrollment did not establish a session"
    );
    Ok(ok(
        json!({"next":result["value"],"recovery_codes":codes.display}),
    ))
}

fn verify(ctx: &mut Context, body: &Value) -> Result<Value> {
    let id = field(body, "challenge_id")?;
    let code = field(body, "code")?;
    let p = match ctx.db.read(|tx| verify_permit(ctx, tx, id))? {
        Ok(p) => p,
        Err(e) => return Ok(e),
    };
    if !ctx.rate_limit("totp_login", &p.user_id, 6, WINDOW)? {
        return Ok(limited());
    }
    ctx.db.clone().write(|tx| {
        if !permit_active(ctx, tx, &p)? {
            return Ok(err("ExpiredChallenge"));
        }
        for (key, mut factor) in tx.list::<totp::Factor>(TOTP, &format!("{}:", p.user_id))? {
            if factor.accept(ctx, &p.user_id, code)? {
                tx.put(TOTP, &key, &factor)?;
                let result = finish_verification(ctx, tx, &p)?;
                ensure!(
                    result["$variant"] == "Ok",
                    "Verification did not establish a session"
                );
                return Ok(result);
            }
        }
        Ok(err("InvalidCode"))
    })
}

fn delete(tx: &mut Tx, user: &str, id: &str) -> Result<()> {
    if !passkeys::remove(tx, user, id)? {
        tx.delete(TOTP, &format!("{user}:{id}"))?;
    }
    Ok(())
}

fn remove(ctx: &mut Context, id: &str) -> Result<Value> {
    if !crate::token(id) {
        return Ok(err("Forbidden"));
    }
    let Some(user) = ctx.session.as_ref().map(|s| s.user_id.clone()) else {
        return Ok(err("SessionExpired"));
    };
    let reply = ctx.db.clone().write(|tx| {
        let factors = factor_list(tx, &user)?;
        if !factors.iter().any(|f| f["id"] == id) {
            return Ok(err("Forbidden"));
        }
        let last = factors.len() == 1;
        // Avoid disabling required MFA or removing the last login method.
        if last {
            let local = tx
                .get::<User>("users", &user)?
                .is_some_and(|u| u.password_hash.is_some() && u.email.is_some());
            if ctx.mfa_required || (!local && !crate::oidc::linked(ctx, tx, &user)?) {
                return Ok(err("Forbidden"));
            }
        } else if !passkeys::enabled(ctx)
            && !factors
                .iter()
                .any(|f| f["id"] != id && f["kind"]["$variant"] == "Totp")
        {
            // The deployment might have disabled previously enrolled passkeys.
            return Ok(err("Forbidden"));
        }
        if let Err(e) = flows::management(ctx, tx, &format!("auth.remove:{id}"))? {
            return Ok(e);
        }
        delete(tx, &user, id)?;
        revoke_all(tx, &user)?;
        if last {
            recovery::clear(tx, &user)?;
        }
        let rotated = ctx.issue_session(tx, &user, !last, None)?;
        ensure!(rotated["$variant"] == "Ok", "Failed to rotate MFA session");
        Ok(ok(json!({})))
    })?;
    if reply["$variant"] == "Ok" {
        notify(ctx, &user)?;
    }
    Ok(reply)
}
