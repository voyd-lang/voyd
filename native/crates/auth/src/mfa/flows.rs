//! A permit is a server-held authorization for one browser, purpose and
//! account. All ceremonies, including WebAuthn, recheck it in the write tx.
use super::{SETUP, factor_list, has_factor, recovery};
use crate::{Context, Session, Tx, err, ok, passkeys, random_id};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const FLOWS: &str = "mfa_flows";
const BY_USER: &str = "mfa_by_user";
const TTL: i64 = 5 * 60 * 1000;
pub(super) const MAX_FACTORS: usize = 10;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Permit {
    pub user_id: String,
    pub(super) id: String,
    pub(super) binding: String,
    pub(super) expires: i64,
    pub(super) kind: Purpose,
    pub(super) session_id: Option<String>,
    pub(super) action: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) enum Purpose {
    Login,
    Enroll,
    Recover { replace: Vec<String> },
}

pub(crate) fn cancel(ctx: &Context, tx: &mut Tx) -> Result<()> {
    if let Some(p) = tx.get::<Permit>(FLOWS, &ctx.binding)? {
        tx.delete(BY_USER, &format!("{}:{}", p.user_id, p.binding))?;
    }
    tx.delete(FLOWS, &ctx.binding)?;
    tx.delete(SETUP, &ctx.binding)
}

pub(crate) fn revoke(tx: &mut Tx, user_id: &str) -> Result<()> {
    for (index, key) in tx.list::<String>(BY_USER, &format!("{user_id}:"))? {
        // An older index entry must not cancel an unrelated browser flow.
        if tx
            .get::<Permit>(FLOWS, &key)?
            .is_some_and(|p| p.user_id == user_id)
        {
            tx.delete(FLOWS, &key)?;
            tx.delete(SETUP, &key)?;
        }
        tx.delete(BY_USER, &index)?;
    }
    Ok(())
}

fn start(
    ctx: &Context,
    tx: &mut Tx,
    user_id: &str,
    kind: Purpose,
    session: Option<&Session>,
    action: Option<String>,
) -> Result<Permit> {
    cancel(ctx, tx)?;
    // A setup cannot extend the freshness of its original proof.
    let mut expires = ctx.now + TTL;
    if kind == Purpose::Enroll
        && let Some(s) = session
    {
        expires = expires.min(s.mfa_at_ms.unwrap_or(s.authenticated_at_ms) + TTL);
    }
    let p = Permit {
        user_id: user_id.to_owned(),
        id: random_id(),
        binding: ctx.binding.clone(),
        expires,
        kind,
        session_id: session.map(|s| s.id.clone()),
        action,
    };
    tx.put_expiring(FLOWS, &p.binding, &p, p.expires)?;
    tx.put_expiring(
        BY_USER,
        &format!("{user_id}:{}", p.binding),
        &p.binding,
        p.expires,
    )?;
    Ok(p)
}

pub(crate) fn permit_active(ctx: &Context, tx: &Tx, p: &Permit) -> Result<bool> {
    if p.expires <= ctx.now
        || p.binding != ctx.binding
        || tx.get::<Permit>(FLOWS, &p.binding)?.as_ref() != Some(p)
    {
        return Ok(false);
    }
    if let Some(id) = &p.session_id {
        let Some(s) = &ctx.session else {
            return Ok(false);
        };
        return Ok(&s.id == id && s.user_id == p.user_id && ctx.session_active(tx, s)?);
    }
    Ok(true)
}

fn descriptor(p: &Permit, methods: &[&str]) -> Value {
    let methods: Vec<_> = methods
        .iter()
        .map(|name| json!({"$variant": name}))
        .collect();
    json!({ "id": p.id, "methods": methods, "expires_at_ms": p.expires.to_string() })
}

fn enrollment(ctx: &Context, p: &Permit) -> Value {
    let mut methods = vec!["Totp"];
    if passkeys::enabled(ctx) {
        methods.push("Passkey");
    }
    ok(json!({"$variant":"EnrollFactor","challenge": descriptor(p, &methods)}))
}

/// Called after proof of the primary credential, or for a server-requested
/// step up bound to a still-active session and a particular action.
pub(crate) fn challenge(
    ctx: &mut Context,
    tx: &mut Tx,
    user_id: &str,
    action: Option<String>,
) -> Result<Value> {
    let session = if action.is_some() {
        let Some(s) = &ctx.session else {
            return Ok(err("SessionExpired"));
        };
        if s.user_id != user_id || !ctx.session_active(tx, s)? {
            return Ok(err("SessionExpired"));
        }
        Some(s)
    } else {
        None
    };
    let factors = factor_list(tx, user_id)?;
    if factors.is_empty() {
        if action.is_some() {
            return Ok(err("Forbidden"));
        }
        let p = start(ctx, tx, user_id, Purpose::Enroll, None, None)?;
        return Ok(enrollment(ctx, &p));
    }

    let mut methods = Vec::new();
    if factors.iter().any(|f| f["kind"]["$variant"] == "Totp") {
        methods.push("Totp");
    }
    if passkeys::enabled(ctx) && factors.iter().any(|f| f["kind"]["$variant"] == "Passkey") {
        methods.push("Passkey");
    }
    // Lost-device recovery is never a way to approve a sensitive action.
    if action.is_none() && recovery::has_codes(tx, user_id)? {
        methods.push("RecoveryCode");
    }
    if methods.is_empty() {
        return Ok(err("Unavailable"));
    }
    let p = start(ctx, tx, user_id, Purpose::Login, session, action)?;
    let challenge = descriptor(&p, &methods);
    if p.action.is_some() {
        return Ok(
            json!({"$variant":"Err","error":{"$variant":"StepUpRequired","challenge":challenge}}),
        );
    }
    Ok(ok(json!({"$variant":"VerifyFactor","challenge":challenge})))
}

pub(super) fn recover(ctx: &Context, tx: &mut Tx, user_id: &str) -> Result<Value> {
    let replace = factor_list(tx, user_id)?
        .iter()
        .map(|factor| Ok(crate::field(factor, "id")?.to_owned()))
        .collect::<Result<Vec<_>>>()?;
    crate::revoke_all(tx, user_id)?;
    let p = start(ctx, tx, user_id, Purpose::Recover { replace }, None, None)?;
    Ok(enrollment(ctx, &p))
}

pub(crate) fn verify_permit(
    ctx: &Context,
    tx: &Tx,
    challenge_id: &str,
) -> Result<Result<Permit, Value>> {
    let Some(p) = tx.get::<Permit>(FLOWS, &ctx.binding)? else {
        return Ok(Err(err("ExpiredChallenge")));
    };
    if p.kind != Purpose::Login || p.id != challenge_id || !permit_active(ctx, tx, &p)? {
        return Ok(Err(err("ExpiredChallenge")));
    }
    Ok(Ok(p))
}

/// Reauthenticate before adding a factor, and scope that evidence to the
/// same device and management action. An active session alone is insufficient.
pub(super) fn management(
    ctx: &mut Context,
    tx: &mut Tx,
    action: &str,
) -> Result<Result<Session, Value>> {
    let Some(session) = ctx.session.clone() else {
        return Ok(Err(err("SessionExpired")));
    };
    if !ctx.session_active(tx, &session)? {
        return Ok(Err(err("SessionExpired")));
    }
    if has_factor(tx, &session.user_id)? {
        if !ctx.fresh_mfa(&session) || session.action.as_deref() != Some(action) {
            return Ok(Err(challenge(
                ctx,
                tx,
                &session.user_id,
                Some(action.to_owned()),
            )?));
        }
    } else if !ctx.fresh(&session) || (ctx.mfa_required && !ctx.fresh_mfa(&session)) {
        return Ok(Err(err("Forbidden")));
    }
    Ok(Ok(session))
}

pub(crate) fn enroll_permit(ctx: &mut Context, tx: &mut Tx) -> Result<Result<Permit, Value>> {
    if let Some(p) = tx.get::<Permit>(FLOWS, &ctx.binding)?
        && p.kind != Purpose::Login
        && permit_active(ctx, tx, &p)?
    {
        return Ok(Ok(p));
    }
    let session = match management(ctx, tx, "auth.enroll")? {
        Ok(s) => s,
        Err(e) => return Ok(Err(e)),
    };
    if factor_list(tx, &session.user_id)?.len() >= MAX_FACTORS {
        return Ok(Err(err("Conflict")));
    }
    let p = start(
        ctx,
        tx,
        &session.user_id,
        Purpose::Enroll,
        Some(&session),
        None,
    )?;
    Ok(Ok(p))
}

pub(crate) fn finish_verification(ctx: &mut Context, tx: &mut Tx, p: &Permit) -> Result<Value> {
    ensure!(
        p.kind == Purpose::Login && permit_active(ctx, tx, p)?,
        "Stale factor challenge"
    );
    cancel(ctx, tx)?;
    ctx.issue_session(tx, &p.user_id, true, p.action.clone())
}
