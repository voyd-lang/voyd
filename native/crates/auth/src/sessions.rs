//! Public device IDs and private, random bearer secrets have separate lifetimes
//! and purposes. Only a digest of the latter is stored in the database.
use super::{Context, Tx, User, digest, err, field, mfa, ok, random_id, token};
use crate::request::{SESSION, cookie};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const MAX_SESSIONS: usize = 64;

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Session {
    pub id: String,
    pub user_id: String,
    pub last_active_ms: i64,
    pub expires_at_ms: i64,
    pub authenticated_at_ms: i64,
    pub mfa_at_ms: Option<i64>,
    pub action: Option<String>,
    lookup: String,
}

impl Session {
    pub(super) fn public(&self) -> Value {
        json!({"user_id":self.user_id, "expires_at_ms":self.expires_at_ms.to_string()})
    }

    fn signed_in(&self) -> Value {
        ok(json!({"$variant":"SignedIn","session":self.public()}))
    }

    fn remove(&self, tx: &mut Tx) -> Result<()> {
        tx.delete("sessions", &self.lookup)?;
        tx.delete("devices", &format!("{}:{}", self.user_id, self.id))
    }

    fn save(&self, tx: &mut Tx, idle: i64) -> Result<()> {
        let end = self.expires_at_ms.min(self.last_active_ms + idle);
        tx.put_expiring("sessions", &self.lookup, self, end)?;
        tx.put_expiring(
            "devices",
            &format!("{}:{}", self.user_id, self.id),
            &self.lookup,
            end,
        )
    }

    // Keep enumeration and account-wide revocation bounded. Do this only
    // when issuing a new session, under the same write lock as its insertion.
    fn make_room(&self, tx: &mut Tx) -> Result<()> {
        let devices = tx.list::<String>("devices", &format!("{}:", self.user_id))?;
        if devices.len() < MAX_SESSIONS {
            return Ok(());
        }
        let mut existing = Vec::with_capacity(devices.len());
        for (_, lookup) in devices {
            if let Some(session) = tx.get::<Session>("sessions", &lookup)? {
                existing.push(session);
            }
        }
        existing.sort_unstable_by_key(|s| s.last_active_ms);
        let count = existing.len().saturating_sub(MAX_SESSIONS - 1);
        for session in existing.into_iter().take(count) {
            session.remove(tx)?;
        }
        Ok(())
    }
}

pub(crate) fn revoke_all(tx: &mut Tx, user_id: &str) -> Result<()> {
    for (device, lookup) in tx.list::<String>("devices", &format!("{user_id}:"))? {
        tx.delete("sessions", &lookup)?;
        tx.delete("devices", &device)?;
    }
    crate::local::revoke(tx, user_id)?;
    mfa::revoke(tx, user_id)
}

impl Context {
    fn idle_ttl(&self) -> i64 {
        self.config["idleTtlSeconds"].as_i64().unwrap() * 1000
    }

    fn eligible(&self, session: &Session) -> bool {
        (!self.mfa_required || session.mfa_at_ms.is_some())
            && session.expires_at_ms > self.now
            && session.last_active_ms + self.idle_ttl() > self.now
    }

    pub fn session_active(&self, tx: &Tx, session: &Session) -> Result<bool> {
        let Some(live) = tx.get::<Session>("sessions", &session.lookup)? else {
            return Ok(false);
        };
        Ok(session.id == live.id && session.user_id == live.user_id && self.eligible(&live))
    }

    pub(super) fn restore_session(&mut self, lookup: &str) -> Result<()> {
        self.session = self.db.read(|tx| tx.get::<Session>("sessions", lookup))?;
        if let Some(session) = self.session.as_ref()
            && (!self.eligible(session) || session.last_active_ms + 30_000 <= self.now)
        {
            // Re-read under the write lock. Concurrent revocation must win,
            // and a policy change must never resurrect a rejected credential.
            self.session = self.db.write(|tx| {
                let Some(mut current) = tx.get::<Session>("sessions", lookup)? else {
                    return Ok(None);
                };
                if !self.eligible(&current) {
                    current.remove(tx)?;
                    return Ok(None);
                }
                current.last_active_ms = current.last_active_ms.max(self.now);
                current.save(tx, self.idle_ttl())?;
                Ok(Some(current))
            })?;
        }
        Ok(())
    }

    pub fn fresh(&self, session: &Session) -> bool {
        (0..300_000).contains(&(self.now - session.authenticated_at_ms))
    }

    pub fn fresh_mfa(&self, session: &Session) -> bool {
        session
            .mfa_at_ms
            .is_some_and(|at| (0..300_000).contains(&(self.now - at)))
    }

    fn cancel_flows(&self, tx: &mut Tx) -> Result<()> {
        crate::local::cancel(self, tx)?;
        mfa::cancel(self, tx)?;
        for table in ["resume", crate::passkeys::CEREMONIES, "oidc_flows"] {
            tx.delete(table, &self.binding)?;
        }
        Ok(())
    }

    pub fn clear_session(&mut self) {
        self.session = None;
        self.cookies.retain(|c| !c.starts_with(SESSION));
        self.cookies.push(cookie(SESSION, "", 0));
    }

    pub fn finish_primary(&mut self, tx: &mut Tx, user_id: &str, mfa: bool) -> Result<Value> {
        self.finish_oidc(tx, user_id, mfa, self.now)
    }

    pub fn finish_oidc(
        &mut self,
        tx: &mut Tx,
        user_id: &str,
        mfa: bool,
        verified_ms: i64,
    ) -> Result<Value> {
        if !mfa && (self.mfa_required || mfa::has_factor(tx, user_id)?) {
            if let Some(prior) = self.session.as_ref() {
                prior.remove(tx)?;
                self.clear_session();
            }
            self.cancel_flows(tx)?;
            return mfa::challenge(self, tx, user_id, None);
        }
        self.issue_after_proof(tx, user_id, mfa, None, verified_ms.min(self.now))
    }

    pub fn issue_session(
        &mut self,
        tx: &mut Tx,
        user_id: &str,
        mfa: bool,
        action: Option<String>,
    ) -> Result<Value> {
        self.issue_after_proof(tx, user_id, mfa, action, self.now)
    }

    fn issue_after_proof(
        &mut self,
        tx: &mut Tx,
        user_id: &str,
        mfa: bool,
        action: Option<String>,
        verified_ms: i64,
    ) -> Result<Value> {
        ensure!(!self.mfa_required || mfa, "MFA required");
        let session = Session {
            id: random_id(),
            user_id: user_id.to_owned(),
            lookup: String::new(),
            last_active_ms: self.now,
            expires_at_ms: self.now + self.config["sessionTtlSeconds"].as_i64().unwrap() * 1000,
            authenticated_at_ms: verified_ms,
            mfa_at_ms: mfa.then_some(verified_ms),
            action,
        };
        self.replace(tx, session)
    }

    pub fn rotate_session(&mut self, tx: &mut Tx, session: &Session) -> Result<Value> {
        self.replace(
            tx,
            Session {
                id: random_id(),
                action: None,
                last_active_ms: self.now,
                ..session.clone()
            },
        )
    }

    fn replace(&mut self, tx: &mut Tx, mut session: Session) -> Result<Value> {
        ensure!(
            tx.get::<User>("users", &session.user_id)?.is_some(),
            "Unknown account"
        );
        if let Some(old) = self.session.as_ref() {
            old.remove(tx)?;
        }
        self.cancel_flows(tx)?;
        let raw = random_id();
        session.lookup = digest(&raw);
        session.make_room(tx)?;
        session.save(tx, self.idle_ttl())?;
        self.cookies.retain(|c| !c.starts_with(SESSION));
        self.cookies.push(cookie(
            SESSION,
            &raw,
            (session.expires_at_ms - self.now) / 1000,
        ));
        let response = session.signed_in();
        self.session = Some(session);
        Ok(response)
    }

    fn recent(&mut self, tx: &mut Tx, session: &Session, action: &str) -> Result<Value> {
        if action.is_empty()
            || action.len() > 128
            || action.starts_with("auth.")
            || action.chars().any(char::is_control)
        {
            return Ok(err("Forbidden"));
        }
        if self.fresh_mfa(session) && session.action.as_deref() == Some(action) {
            return Ok(ok(json!(session.user_id)));
        }
        mfa::challenge(self, tx, &session.user_id, Some(action.to_owned()))
    }

    pub(super) fn sessions(&mut self, action: &str, body: &Value) -> Result<Value> {
        match action {
            "user_id" | "current" => {
                let optional = match &self.session {
                    None => json!({"$variant":"None"}),
                    Some(session) => {
                        let value = if action == "user_id" {
                            json!(session.user_id)
                        } else {
                            session.public()
                        };
                        json!({"$variant":"Some","value":value})
                    }
                };
                return Ok(ok(optional));
            }
            "sign_out" => {
                self.db.write(|tx| {
                    self.cancel_flows(tx)?;
                    if let Some(session) = self.session.as_ref() {
                        session.remove(tx)?;
                    }
                    Ok(())
                })?;
                self.clear_session();
                return Ok(ok(json!({})));
            }
            _ => {}
        }
        let Some(session) = self.session.clone() else {
            return Ok(err("SessionExpired"));
        };
        self.db.clone().write(|tx| {
            if !self.session_active(tx, &session)? {
                return Ok(err("SessionExpired"));
            }
            match action {
                "recent_mfa" => self.recent(tx, &session, field(body, "action")?),
                "sessions" => {
                    let mut rows = Vec::new();
                    for (_, lookup) in
                        tx.list::<String>("devices", &format!("{}:", session.user_id))?
                    {
                        if let Some(s) = tx.get::<Session>("sessions", &lookup)? {
                            rows.push(
                                json!({"id":s.id,"label":"Device","current":s.id==session.id,
                                "last_active_ms":s.last_active_ms.to_string()}),
                            );
                        }
                    }
                    Ok(ok(Value::Array(rows)))
                }
                "revoke_session" => {
                    let id = field(body, "id")?;
                    if !token(id) {
                        return Ok(err("Forbidden"));
                    }
                    let key = format!("{}:{id}", session.user_id);
                    if let Some(lookup) = tx.get::<String>("devices", &key)? {
                        tx.delete("sessions", &lookup)?;
                        tx.delete("devices", &key)?;
                    }
                    if id == session.id {
                        self.cancel_flows(tx)?;
                        self.clear_session();
                    }
                    Ok(ok(json!({})))
                }
                "sign_out_all" => {
                    revoke_all(tx, &session.user_id)?;
                    self.cancel_flows(tx)?;
                    self.clear_session();
                    Ok(ok(json!({})))
                }
                _ => Ok(err("Unsupported")),
            }
        })
    }
}
