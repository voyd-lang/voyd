//! Translate trusted HTTP metadata into an isolated request context.
use super::{AuthService, Context, err, field, identifier, limited, now_ms, ok, random_id, token};
use crate::{digest, local, mfa, oidc, passkeys};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

pub(super) const SESSION: &str = "__Host-voyd-session";
const FLOW: &str = "__Host-voyd-flow";

pub(super) fn cookie(name: &str, value: &str, ttl: i64) -> String {
    format!("{name}={value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={ttl}")
}

fn read_cookie<'a>(header: &'a str, name: &str) -> Result<Option<&'a str>> {
    let mut value = None;
    for pair in header.split(';') {
        let Some((key, raw)) = pair.trim().split_once('=') else {
            continue;
        };
        if key == name {
            ensure!(value.is_none(), "Ambiguous cookie");
            ensure!(token(raw), "Invalid cookie");
            value = Some(raw);
        }
    }
    Ok(value)
}

impl AuthService {
    fn allowed(&self, input: &Value, action: &str) -> bool {
        let Some(method) = input["method"].as_str() else {
            return false;
        };
        let Some(path) = input["path"].as_str() else {
            return false;
        };
        let prefix = self.config["prefix"].as_str().unwrap();
        let body = &input["payload"];
        if !body.is_object()
            // RequestIdentity guards do not carry a route policy. Requiring
            // the registered policy to agree with the host makes it impossible
            // for sign-in and application guards to apply different policies.
            || (!matches!(action, "user_id" | "recent_mfa") && input["mfa"] != self.config["mfa"])
            || action.len() > 80
            || path.len() > 4096
            || input["cookie"].as_str().is_some_and(|h| h.len() > 16384)
            || serde_json::to_vec(body).map_or(true, |b| b.len() > 128 * 1024)
        {
            return false;
        }
        match action {
            "user_id" if matches!(method, "GET" | "HEAD") => return true,
            "user_id" | "recent_mfa" => {}
            "oidc_callback" => {
                let Some(provider) = body["provider"].as_str() else {
                    return false;
                };
                return method == "GET"
                    && identifier(provider)
                    && path == format!("{prefix}/oidc/{provider}/callback");
            }
            other => {
                if method != "POST" || !identifier(other) {
                    return false;
                }
                let suffix = match other {
                    "begin_sign_up" => "signup",
                    "complete_sign_up" => "signup/complete",
                    _ => other,
                };
                if path != format!("{prefix}/{suffix}") {
                    return false;
                }
            }
        }
        input["origin"] == self.config["origin"]
            && input["csrf"] == "1"
            && (input["fetch_site"].is_null() || input["fetch_site"] == "same-origin")
    }

    pub(super) fn context(&self, input: &Value, action: &str) -> Result<Option<Context>> {
        let header = input["cookie"].as_str().unwrap_or("");
        let (Ok(flow), Ok(bearer)) = (read_cookie(header, FLOW), read_cookie(header, SESSION))
        else {
            return Ok(None);
        };
        let flow = flow.map(str::to_owned).unwrap_or_else(random_id);
        let mut cookies = Vec::new();
        if !matches!(action, "user_id" | "current" | "sessions") {
            cookies.push(cookie(FLOW, &flow, 1800));
        }
        // Configuration sets a floor on registration. Routes may narrow it.
        let registration = match (
            input["registration"].as_str(),
            self.config["registration"].as_str(),
        ) {
            (_, Some("closed")) | (Some("closed"), _) => "Closed",
            (Some("invite" | "open"), Some("invite")) | (Some("invite"), _) => "InviteOnly",
            (Some("open"), Some("open")) => "Open",
            _ => "Closed",
        };
        let mut ctx = Context {
            config: self.config.as_ref().clone(),
            db: self.db.clone(),
            path: field(input, "path")?.to_owned(),
            now: now_ms(),
            registration: registration.to_owned(),
            mfa_required: self.config["mfa"] == "required",
            binding: digest(&flow),
            redirect: None,
            session: None,
            cookies,
        };
        if let Some(raw) = bearer {
            ctx.restore_session(&digest(raw))?;
        }
        Ok(Some(ctx))
    }

    pub(super) fn process(&self, input: &Value) -> Result<Value> {
        let action = field(input, "action")?;
        if !self.allowed(input, action) {
            return Ok(json!({"result":err("Forbidden")}));
        }
        let Some(mut ctx) = self.context(input, action)? else {
            return Ok(json!({"result":err("Forbidden")}));
        };
        let result = ctx.dispatch(action, &input["payload"])?;
        let mut reply = json!({"result":result,"cookies":ctx.cookies});
        if let Some(path) = ctx.redirect {
            ensure!(
                action == "oidc_callback" && path == "/",
                "Invalid destination"
            );
            reply["redirect"] = json!(path);
        }
        Ok(reply)
    }
}

impl Context {
    fn dispatch(&mut self, action: &str, body: &Value) -> Result<Value> {
        if !matches!(
            action,
            "user_id" | "current" | "sign_out" | "sign_out_all" | "revoke_session"
        ) && !self.rate_limit("auth", "global", 1200, 60_000)?
        {
            return Ok(limited(60));
        }
        match action {
            "begin_sign_up"
            | "complete_sign_up"
            | "request_password_reset"
            | "reset_password"
            | "sign_in"
            | "change_password"
            | "verify_email" => local::handle(self, action, body),
            "reauthenticate" if body["provider"].is_null() => local::handle(self, action, body),
            "sign_in_with" | "link_provider" | "unlink_provider" | "oidc_callback"
            | "reauthenticate" => oidc::handle(self, action, body),
            "factors"
            | "begin_totp"
            | "confirm_totp"
            | "verify_totp"
            | "use_recovery_code"
            | "regenerate_recovery_codes"
            | "remove_factor" => mfa::handle(self, action, body),
            "passkey_start" | "enroll_passkey" | "verify_passkey" | "sign_in_with_passkey" => {
                passkeys::handle(self, action, body)
            }
            "resume" => self.resume(),
            _ => self.sessions(action, body),
        }
    }

    pub fn set_resume(&self, tx: &mut crate::Tx, outcome: &Value) -> Result<()> {
        tx.put_expiring("resume", &self.binding, outcome, self.now + 300_000)
    }

    fn resume(&self) -> Result<Value> {
        self.db.write(|tx| {
            let Some(outcome) = tx.get::<Value>("resume", &self.binding)? else {
                return Ok(ok(json!({"$variant":"None"})));
            };
            tx.delete("resume", &self.binding)?;
            if outcome["$variant"] == "Err" {
                return Ok(outcome);
            }
            let pending = &outcome["value"];
            if pending["$variant"] == "SignedIn" {
                let Some(session) = self.session.as_ref() else {
                    return Ok(err("SessionExpired"));
                };
                if pending["session"] != session.public() || !self.session_active(tx, session)? {
                    return Ok(err("SessionExpired"));
                }
            }
            Ok(ok(json!({"$variant":"Some","value":pending})))
        })
    }
}
