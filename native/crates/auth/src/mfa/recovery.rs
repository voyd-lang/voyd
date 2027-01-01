//! Recovery codes are high-entropy secrets. An explicit slot lets the service
//! verify a single Argon2id hash without testing the entire set.
use super::{Permit, WINDOW, flows, limited, notify, permit_active, verify_permit};
use crate::{Context, Tx, err, field, local::password, ok, random_id};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

const TABLE: &str = "mfa_recovery";
const ACTION: &str = "auth.regenerate";
const COUNT: usize = 6;

pub(crate) struct RecoveryCodes {
    pub(super) display: Vec<String>,
    hashes: Vec<Option<String>>,
}

/// Called after primary proof and outside any transaction.
pub(crate) fn recovery_codes() -> Result<RecoveryCodes> {
    let mut display = Vec::with_capacity(COUNT);
    let mut hashes = Vec::with_capacity(COUNT);
    for index in 0..COUNT {
        let code = format!("{}-{}", index + 1, random_id());
        hashes.push(Some(password::hash(&code)?));
        display.push(code);
    }
    Ok(RecoveryCodes { display, hashes })
}

impl RecoveryCodes {
    pub(super) fn store(&self, tx: &mut Tx, user: &str) -> Result<()> {
        tx.put(TABLE, user, &self.hashes)
    }
}

pub(super) fn has_codes(tx: &Tx, user: &str) -> Result<bool> {
    Ok(tx
        .get::<Vec<Option<String>>>(TABLE, user)?
        .is_some_and(|hashes| hashes.iter().any(Option::is_some)))
}

pub(super) fn clear(tx: &mut Tx, user: &str) -> Result<()> {
    tx.delete(TABLE, user)
}

fn load(tx: &Tx, user: &str) -> Result<Vec<Option<String>>> {
    Ok(tx.get(TABLE, user)?.unwrap_or_default())
}

pub(super) fn consume(ctx: &mut Context, body: &Value) -> Result<Value> {
    let id = field(body, "challenge_id")?;
    let code = field(body, "code")?;
    let permit = match ctx.db.read(|tx| verify_permit(ctx, tx, id))? {
        Ok(p) if p.action.is_none() => p,
        Ok(_) => return Ok(err("Forbidden")),
        Err(e) => return Ok(e),
    };
    if !ctx.rate_limit("mfa_recovery", &permit.user_id, 5, WINDOW)? {
        return Ok(limited());
    }
    let Some(slot) = code
        .split_once('-')
        .and_then(|(n, _)| n.parse::<usize>().ok())
        .and_then(|i| i.checked_sub(1))
        .filter(|s| *s < COUNT && code.len() <= 96)
    else {
        return Ok(err("InvalidCode"));
    };
    let hashes = ctx.db.read(|tx| load(tx, &permit.user_id))?;
    let Some(Some(saved)) = hashes.get(slot) else {
        return Ok(err("InvalidCode"));
    };
    if !password::verify(code, Some(saved))? {
        return Ok(err("InvalidCode"));
    }
    let reply = ctx
        .db
        .clone()
        .write(|tx| redeem(ctx, tx, &permit, slot, saved))?;
    if reply["$variant"] == "Ok" {
        notify(ctx, &permit.user_id)?;
    }
    Ok(reply)
}

fn redeem(
    ctx: &mut Context,
    tx: &mut Tx,
    permit: &Permit,
    slot: usize,
    saved: &str,
) -> Result<Value> {
    if !permit_active(ctx, tx, permit)? {
        return Ok(err("ExpiredChallenge"));
    }
    let mut hashes = load(tx, &permit.user_id)?;
    if hashes.get(slot).and_then(Option::as_deref) != Some(saved) {
        return Ok(err("InvalidCode"));
    }
    hashes[slot] = None;
    tx.put(TABLE, &permit.user_id, &hashes)?;
    // Grant only restricted replacement enrollment. Keep MFA mandatory if
    // the user abandons recovery before proving a new authenticator.
    flows::recover(ctx, tx, &permit.user_id)
}

pub(super) fn regenerate(ctx: &mut Context) -> Result<Value> {
    let session = match ctx
        .db
        .clone()
        .write(|tx| flows::management(ctx, tx, ACTION))?
    {
        Ok(session) => session,
        Err(e) => return Ok(e),
    };
    if !ctx.db.read(|tx| super::has_factor(tx, &session.user_id))? {
        return Ok(err("Forbidden"));
    }
    if !ctx.rate_limit("mfa_regenerate", &session.user_id, 3, WINDOW)? {
        return Ok(limited());
    }
    let codes = recovery_codes()?;
    let result = ctx.db.clone().write(|tx| {
        // Consume the exact step-up session, including when a concurrent
        // replacement or credential change finished while the hashes ran.
        if !ctx.session_active(tx, &session)? {
            return Ok(err("SessionExpired"));
        }
        codes.store(tx, &session.user_id)?;
        flows::revoke(tx, &session.user_id)?;
        let rotated = ctx.issue_session(tx, &session.user_id, true, None)?;
        ensure!(rotated["$variant"] == "Ok", "Failed to rotate MFA session");
        Ok(ok(json!(codes.display)))
    })?;
    if result["$variant"] == "Ok" {
        notify(ctx, &session.user_id)?;
    }
    Ok(result)
}
