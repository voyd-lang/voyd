//! These decisions, both identity indexes and any session changes share one
//! write transaction. No profile claim, including email, identifies an account.
use super::{Flow, Identity, Intent, Provider};
use crate::{Context, Session, Tx, User, digest, err, field, local, mfa, ok, revoke_all};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

const OWNERS: &str = "oidc_owners";
const LINKS: &str = "oidc_links";

// Hash a length-unambiguous pair to keep keys within LMDB's key size limit.
fn key(issuer: &str, id: &str) -> String {
    digest(&json!([issuer, id]).to_string())
}

pub(super) fn require_proof(
    ctx: &mut Context,
    tx: &mut Tx,
    session: &Session,
    action: &str,
) -> Result<Option<Value>> {
    if !ctx.session_active(tx, session)? {
        return Ok(Some(err("SessionExpired")));
    }
    if mfa::has_factor(tx, &session.user_id)?
        && (!ctx.fresh_mfa(session) || session.action.as_deref() != Some(action))
    {
        return mfa::challenge(ctx, tx, &session.user_id, Some(action.to_owned())).map(Some);
    }
    if !ctx.fresh(session) || (ctx.mfa_required && !ctx.fresh_mfa(session)) {
        return Ok(Some(err("Forbidden")));
    }
    Ok(None)
}

pub(super) fn finish(
    ctx: &mut Context,
    tx: &mut Tx,
    flow: &Flow,
    identity: Identity,
    notify_email: &mut Option<String>,
) -> Result<Value> {
    let subject = key(&flow.issuer, &identity.subject);
    let owner = tx.get::<String>(OWNERS, &subject)?;
    if flow.intent == Intent::Login {
        let id = match owner {
            Some(id) => id,
            None => {
                if !ctx.invite_hash_allowed(tx, flow.invitation_hash.as_deref())? {
                    return Ok(err("RegistrationClosed"));
                }
                let user = User::new(identity.email, None, ctx.now);
                if let Some(email) = &user.email {
                    if tx.get::<String>("emails", email)?.is_some() {
                        return Ok(err("Conflict"));
                    }
                    tx.put("emails", email, &user.id)?;
                }
                ctx.consume_invite_hash(tx, flow.invitation_hash.as_deref())?;
                tx.put("users", &user.id, &user)?;
                tx.put(OWNERS, &subject, &user.id)?;
                tx.put(LINKS, &key(&flow.issuer, &user.id), &subject)?;
                user.id
            }
        };
        return ctx.finish_oidc(tx, &id, identity.mfa, identity.verified_ms);
    }

    let Some(session) = ctx.session.clone() else {
        return Ok(err("SessionExpired"));
    };
    if flow.session_id.as_ref() != Some(&session.id) || !ctx.session_active(tx, &session)? {
        return Ok(err("SessionExpired"));
    }
    let user_id = &session.user_id;
    if flow.intent == Intent::Reauthenticate {
        if owner.as_ref() != Some(user_id) {
            return Ok(err("InvalidCredentials"));
        }
        return ctx.finish_oidc(tx, user_id, identity.mfa, identity.verified_ms);
    }

    // Recheck proof on callback. A provider may take long enough to let a
    // previously valid proof expire or a concurrent factor change revoke it.
    let action = format!("auth.link_provider:{}", flow.provider);
    if let Some(denied) = require_proof(ctx, tx, &session, &action)? {
        return Ok(denied);
    }
    let link = key(&flow.issuer, user_id);
    if owner.is_some() || tx.get::<String>(LINKS, &link)?.is_some() {
        return Ok(err("Conflict"));
    }
    let Some(user) = tx.get::<User>("users", user_id)? else {
        return Ok(err("SessionExpired"));
    };
    tx.put(OWNERS, &subject, user_id)?;
    tx.put(LINKS, &link, &subject)?;
    *notify_email = user.email;
    ctx.rotate_session(tx, &session)
}

// A passkey enrolled as a factor need not be discoverable. Count only
// independent primary credentials that are still configured on this server.
pub(crate) fn linked(ctx: &Context, tx: &Tx, user_id: &str) -> Result<bool> {
    linked_except(ctx, tx, user_id, None)
}

fn linked_except(ctx: &Context, tx: &Tx, user_id: &str, removed: Option<&str>) -> Result<bool> {
    if let Some(providers) = ctx.config["oidc"].as_object() {
        for provider in providers.values() {
            let issuer = field(provider, "issuer")?;
            if Some(issuer) != removed && tx.get::<String>(LINKS, &key(issuer, user_id))?.is_some()
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(super) fn unlink(ctx: &mut Context, name: &str, provider: &Provider) -> Result<Value> {
    let Some(session) = ctx.session.clone() else {
        return Ok(err("SessionExpired"));
    };
    let mut notify_email = None;
    let result = ctx.db.clone().write(|tx| {
        let action = format!("auth.unlink_provider:{name}");
        if let Some(denied) = require_proof(ctx, tx, &session, &action)? {
            return Ok(denied);
        }
        let user_id = &session.user_id;
        let Some(user) = tx.get::<User>("users", user_id)? else {
            return Ok(err("SessionExpired"));
        };
        let link = key(&provider.issuer, user_id);
        let Some(subject) = tx.get::<String>(LINKS, &link)? else {
            return Ok(err("Conflict"));
        };
        let local = user.password_hash.is_some() && user.email.is_some();
        if !local && !linked_except(ctx, tx, user_id, Some(&provider.issuer))? {
            return Ok(err("Conflict"));
        }
        ensure!(
            tx.get::<String>(OWNERS, &subject)?.as_ref() == Some(user_id),
            "Invalid OIDC link"
        );
        tx.delete(OWNERS, &subject)?;
        tx.delete(LINKS, &link)?;
        // Invalidate old sessions and challenges obtained using this issuer.
        revoke_all(tx, user_id)?;
        ctx.rotate_session(tx, &session)?;
        notify_email = user.email;
        Ok(ok(json!({})))
    })?;
    if let Some(email) = notify_email {
        let _ = local::notify(ctx, &email, "provider_unlinked");
    }
    Ok(result)
}
