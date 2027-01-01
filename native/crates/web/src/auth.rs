//! Authentication operations are bound to the original request. Only the
//! result crosses the guest boundary, never session credentials or headers.
use crate::fields::{Staged, single, string};
use anyhow::{Context, Result, ensure};
use hyper::http::request::Parts;
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};
use voyd_auth::AuthService;
use voyd_runtime::Grants;

struct Request {
    context: Value,
    executed: Cell<bool>,
}

#[derive(Clone, Copy, PartialEq)]
enum Operation {
    Identity,
    Recent,
    Execute,
}

pub fn bind(
    service: &AuthService,
    parts: &Parts,
    fields: &Staged,
    grants: &mut Grants,
) -> Result<()> {
    let request = Rc::new(Request::new(parts)?);
    for (id, operation) in [
        ("voyd.auth.request.user_id", Operation::Identity),
        ("voyd.auth.request.recent_mfa", Operation::Recent),
        ("voyd.auth.server.execute", Operation::Execute),
    ] {
        let request = request.clone();
        let fields = fields.clone();
        let service = service.clone();
        let signal = grants.cancellation();
        grants.grant(id, move |args| {
            let request = request.clone();
            let fields = fields.clone();
            let service = service.clone();
            let signal = signal.clone();
            async move {
                ensure!(!signal.is_cancelled(), "Cancelled authentication request");
                fields.borrow_mut().private()?;
                let result = match request.input(operation, &args) {
                    Ok(input) => {
                        let callback = input["action"] == "oidc_callback";
                        match service.handle(input).await {
                            Ok(reply) => stage(reply, &fields, callback)?,
                            Err(_) => failure("Unavailable"),
                        }
                    }
                    Err(_) => failure("Forbidden"),
                };
                Ok(if operation == Operation::Identity {
                    result
                } else {
                    Value::String(result.to_string())
                })
            }
        })?;
    }
    Ok(())
}

impl Request {
    fn new(parts: &Parts) -> Result<Self> {
        let mut context = json!({"method": parts.method.as_str(), "path": parts.uri.path()});
        for (field, header, limit) in [
            ("cookie", "cookie", 16384),
            ("origin", "origin", 2048),
            ("csrf", "x-voyd-csrf", 128),
            ("fetch_site", "sec-fetch-site", 128),
        ] {
            if let Some(value) = single(&parts.headers, header, limit)? {
                context[field] = value.into();
            }
        }
        Ok(Self {
            context,
            executed: Cell::new(false),
        })
    }

    fn input(&self, operation: Operation, args: &[Value]) -> Result<Value> {
        let mut input = self.context.clone();
        let (action, payload) = match operation {
            Operation::Identity => ("user_id", json!({})),
            Operation::Recent => ("recent_mfa", json!({"action":string(args, 0)?})),
            Operation::Execute => {
                ensure!(
                    !self.executed.replace(true),
                    "Repeated authentication operation"
                );
                let action = string(args, 0)?;
                let body = string(args, 1)?;
                let registration = string(args, 2)?;
                let mfa = string(args, 3)?;
                // The service checks the exact configured path (including
                // provider), CSRF, origin and all policy floors independently.
                ensure!(
                    !matches!(action, "user_id" | "recent_mfa")
                        && input["method"]
                            == if action == "oidc_callback" {
                                "GET"
                            } else {
                                "POST"
                            }
                        && matches!(registration, "open" | "invite" | "closed")
                        && matches!(mfa, "required" | "optional")
                        && body.len() <= 128 * 1024,
                    "Forbidden authentication operation"
                );
                // Leave room for the trusted request envelope on either host.
                let payload = crate::json::parse_bounded(body.as_bytes(), 120)?;
                ensure!(payload.is_object(), "Expected authentication payload");
                input["registration"] = registration.into();
                input["mfa"] = mfa.into();
                (action, payload)
            }
        };
        input["action"] = action.into();
        input["payload"] = payload;
        Ok(input)
    }
}

fn failure(kind: &str) -> Value {
    json!({"$variant":"Err","error":{"$variant":kind}})
}

fn stage(mut reply: Value, fields: &Staged, callback: bool) -> Result<Value> {
    ensure!(reply["result"].is_object(), "Invalid authentication result");
    let mut fields = fields.borrow_mut();
    if let Some(cookies) = reply.get("cookies") {
        for value in cookies
            .as_array()
            .context("Invalid authentication cookies")?
        {
            fields.session_cookie(value.as_str().context("Invalid authentication cookie")?)?;
        }
    }
    if let Some(redirect) = reply.get("redirect") {
        ensure!(callback, "Unexpected authentication redirect");
        fields.redirect(
            redirect
                .as_str()
                .context("Invalid authentication redirect")?,
            303,
            true,
        )?;
    }
    Ok(reply["result"].take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::response::Reply;
    use hyper::header::{CACHE_CONTROL, LOCATION, SET_COOKIE};

    fn endpoint() -> Vec<Value> {
        vec![
            json!("sign_in"),
            json!("{}"),
            json!("open"),
            json!("required"),
        ]
    }

    fn request(method: &str) -> Result<Request> {
        let (parts, _) = hyper::Request::builder()
            .uri("/auth/sign_in?state=private")
            .method(method)
            .header("origin", "https://example.test")
            .header("cookie", "__Host-voyd-session=trusted")
            .body(())?
            .into_parts();
        Request::new(&parts)
    }

    #[test]
    fn trusted_context_cannot_be_overridden_or_replayed() -> Result<()> {
        let request = request("POST")?;
        let mut args = endpoint();
        args[1] = json!(r#"{"cookie":"spoof","csrf":"1","method":"GET","mfa":"optional"}"#);
        let input = request.input(Operation::Execute, &args)?;
        assert_eq!(input["cookie"], "__Host-voyd-session=trusted");
        assert_eq!(input["origin"], "https://example.test");
        assert_eq!(input["path"], "/auth/sign_in");
        assert_eq!(input["method"], "POST");
        assert_eq!(input["mfa"], "required");
        assert!(input.get("csrf").is_none());
        assert!(request.input(Operation::Execute, &args).is_err());
        let recent = request.input(Operation::Recent, &[json!("change_email")])?;
        assert_eq!(recent["action"], "recent_mfa");
        assert_eq!(recent["payload"]["action"], "change_email");
        Ok(())
    }

    #[test]
    fn ambiguous_headers_and_invalid_operations_are_rejected() -> Result<()> {
        for header in ["Origin", "Cookie", "X-Voyd-CSRF", "Sec-Fetch-Site"] {
            let (parts, _) = hyper::Request::builder()
                .header(header, "1")
                .header(header, "2")
                .body(())?
                .into_parts();
            assert!(Request::new(&parts).is_err(), "{header}");
        }
        assert!(
            request("GET")?
                .input(Operation::Execute, &endpoint())
                .is_err()
        );
        for (index, value) in [
            (0, "user_id"),
            (0, "recent_mfa"),
            (0, "oidc_callback"),
            (2, "allow"),
            (3, "none"),
            (1, r#"{"id":"a","id":"b"}"#),
            (1, "null"),
        ] {
            let mut args = endpoint();
            args[index] = json!(value);
            assert!(
                request("POST")?.input(Operation::Execute, &args).is_err(),
                "{value}"
            );
        }
        Ok(())
    }

    #[test]
    fn only_the_public_auth_result_reaches_application_code() -> Result<()> {
        let fields = Staged::default();
        fields.borrow_mut().private()?;
        let public = json!({"$variant":"Ok","value":{}});
        let reply =
            json!({"result":public,"cookies":["__Host-voyd-session=private"],"redirect":"/"});
        assert!(stage(reply.clone(), &Staged::default(), false).is_err());
        assert_eq!(stage(reply, &fields, true)?, public);
        assert!(fields.borrow_mut().redirect("/other", 303, false).is_err());
        let mut response = Reply::text("guest", 200);
        fields.take().apply(&mut response)?;
        assert_eq!(response.status, 303);
        assert!(response.body.is_empty());
        assert!(response.headers[SET_COOKIE].is_sensitive());
        assert_eq!(response.headers[LOCATION], "/");
        assert_eq!(response.headers[CACHE_CONTROL], "no-store");
        Ok(())
    }
}
