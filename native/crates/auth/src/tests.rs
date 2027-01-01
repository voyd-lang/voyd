//! Trusted-host request boundary, session lifecycle and private persistence.
//! Provider-specific challenge and sign-in tests live alongside each provider.
use super::*;
use crate::request::SESSION;
use tempfile::TempDir;

fn service() -> Result<(TempDir, AuthService)> {
    let dir = tempfile::tempdir()?;
    let mut config = test_config();
    config["path"] = json!(dir.path().join("auth"));
    Ok((dir, AuthService::open(config)?))
}

fn request(action: &str, cookie: &str) -> Value {
    json!({
        "action":action, "payload":{}, "registration":"open", "mfa":"optional",
        "path":format!("/auth/{action}"), "method":"POST", "cookie":cookie,
        "origin":"https://example.test","fetch_site":"same-origin","csrf":"1"
    })
}

fn identity(cookie: &str) -> Value {
    json!({"action":"user_id","payload":{},"method":"GET","path":"/timeline","cookie":cookie})
}

fn account(service: &AuthService) -> Result<(Context, User)> {
    let ctx = service
        .context(&request("sign_in", ""), "sign_in")?
        .unwrap();
    let user = User::new(None, None, ctx.now);
    service.db.write(|tx| tx.put("users", &user.id, &user))?;
    Ok((ctx, user))
}

fn bearer(ctx: &Context) -> &str {
    ctx.cookies
        .iter()
        .find(|c| c.starts_with(SESSION))
        .unwrap()
        .split(';')
        .next()
        .unwrap()
}

fn sign_in(ctx: &mut Context, user: &User) -> Result<String> {
    let signed = ctx
        .db
        .clone()
        .write(|tx| ctx.finish_primary(tx, &user.id, false))?;
    assert_eq!(signed["value"]["$variant"], "SignedIn");
    Ok(bearer(ctx).to_string())
}

fn anonymous() -> Value {
    ok(json!({"$variant":"None"}))
}

#[test]
fn origin_csrf_and_actual_route_are_checked_before_dispatch() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let cookie = sign_in(&mut ctx, &user)?;
    for (key, spoof) in [
        ("method", json!("GET")),
        ("path", json!("/auth/current")),
        ("path", json!("/other/sign_out")),
        ("origin", json!("https://other.test")),
        ("origin", Value::Null),
        ("csrf", Value::Null),
        ("fetch_site", json!("same-site")),
        ("cookie", json!(format!("{cookie}; {cookie}"))),
        ("cookie", json!(format!("{cookie}; __Host-voyd-flow=bad"))),
    ] {
        let mut input = request("sign_out", &cookie);
        input[key] = spoof;
        assert_eq!(
            service.process(&input)?["result"],
            err("Forbidden"),
            "{key}"
        );
    }
    let mut write = identity(&cookie);
    write["method"] = json!("PATCH");
    write["origin"] = json!("https://example.test");
    assert_eq!(service.process(&write)?["result"], err("Forbidden"));
    write["csrf"] = json!("1");
    let expected = ok(json!({"$variant":"Some","value":user.id}));
    assert_eq!(service.process(&write)?["result"], expected);
    assert_eq!(service.process(&identity(&cookie))?["result"], expected);

    let mut callback = json!({"action":"oidc_callback","payload":{"provider":"demo"},"method":"GET",
        "path":"/auth/oidc/other/callback","mfa":"optional","registration":"open"});
    assert_eq!(service.process(&callback)?["result"], err("Forbidden"));
    callback["path"] = json!("/auth/oidc/demo/callback");
    assert_eq!(service.process(&callback)?["result"], err("Unsupported"));
    Ok(())
}

#[test]
fn required_mfa_applies_to_preexisting_password_sessions_and_all_guards() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let cookie = sign_in(&mut ctx, &user)?;
    let mut config = ctx.config.clone();
    config.as_object_mut().unwrap().remove("mfa");
    drop(ctx);
    drop(service);
    let required = AuthService::open(config.clone())?;
    let mut current = request("current", &cookie);
    assert_eq!(required.process(&current)?["result"], err("Forbidden"));
    current["mfa"] = json!("required");
    assert_eq!(required.process(&current)?["result"], anonymous());
    assert_eq!(required.process(&identity(&cookie))?["result"], anonymous());
    let mut guard = request("recent_mfa", &cookie);
    guard["payload"] = json!({"action":"publish"});
    guard.as_object_mut().unwrap().remove("mfa");
    assert_eq!(required.process(&guard)?["result"], err("SessionExpired"));
    let mut ctx = required.context(&current, "current")?.unwrap();
    let result = required
        .db
        .write(|tx| ctx.finish_primary(tx, &user.id, false))?;
    assert_eq!(result["value"]["$variant"], "EnrollFactor");
    assert!(ctx.session.is_none());

    let mut logout = request("sign_out", &cookie);
    logout["mfa"] = json!("required");
    assert_eq!(required.process(&logout)?["result"]["$variant"], "Ok");
    drop(ctx);
    drop(required);
    config["mfa"] = json!("optional");
    let relaxed = AuthService::open(config)?;
    assert_eq!(relaxed.process(&identity(&cookie))?["result"], anonymous());
    Ok(())
}

#[test]
fn step_up_requires_the_exact_fresh_application_action() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    for action in ["auth.enroll", "delete_account"] {
        service
            .db
            .write(|tx| ctx.issue_session(tx, &user.id, true, Some(action.to_owned())))?;
        let mut guard = request("recent_mfa", bearer(&ctx));
        guard["path"] = json!("/account");
        guard["payload"] = json!({"action":action});
        let expected = match action {
            "auth.enroll" => err("Forbidden"),
            _ => ok(json!(user.id)),
        };
        assert_eq!(service.process(&guard)?["result"], expected);
        guard["payload"]["action"] = json!("publish");
        assert_eq!(service.process(&guard)?["result"], err("Forbidden"));
    }
    ctx.now += 300_000;
    assert_eq!(
        ctx.sessions("recent_mfa", &json!({"action":"delete_account"}))?,
        err("Forbidden")
    );
    Ok(())
}

#[test]
fn rotation_replaces_bearer_and_only_exposes_public_fields() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let old = sign_in(&mut ctx, &user)?;
    let new = sign_in(&mut ctx, &user)?;
    assert_ne!(old, new);
    assert_eq!(service.process(&identity(&old))?["result"], anonymous());
    let session = ctx.session.as_ref().unwrap();
    let public = session.public();
    assert_eq!(
        public,
        json!({"user_id":user.id,"expires_at_ms":session.expires_at_ms.to_string()})
    );
    let current = service.process(&request("current", &new))?;
    assert_eq!(
        current["result"],
        ok(json!({"$variant":"Some","value":public}))
    );
    let listed = service.process(&request("sessions", &new))?;
    let row = &listed["result"]["value"][0];
    assert_eq!(row["current"], true);
    assert_eq!(row["id"], session.id);
    let forged = format!("{SESSION}={}", session.id);
    assert_eq!(service.process(&identity(&forged))?["result"], anonymous());
    assert!(
        ctx.cookies
            .iter()
            .all(|c| c.contains("; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="))
    );
    let secret = new.split_once('=').unwrap().1;
    assert!(
        service
            .db
            .read(|tx| tx.get::<Session>("sessions", secret))?
            .is_none()
    );
    assert!(!listed.to_string().contains(secret));
    Ok(())
}

#[test]
fn device_management_is_owner_scoped_and_logout_is_idempotent() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let primary = sign_in(&mut ctx, &user)?;
    let id = ctx.session.as_ref().unwrap().id.clone();
    let (mut other, other_user) = account(&service)?;
    let foreign = sign_in(&mut other, &other_user)?;
    let mut revoke = request("revoke_session", &foreign);
    revoke["payload"] = json!({"id":id});
    service.process(&revoke)?;
    assert_ne!(service.process(&identity(&primary))?["result"], anonymous());
    let mut second = service
        .context(&request("sign_in", ""), "sign_in")?
        .unwrap();
    let same_owner = sign_in(&mut second, &user)?;
    revoke["cookie"] = json!(same_owner);
    service.process(&revoke)?;
    assert_eq!(service.process(&identity(&primary))?["result"], anonymous());
    // The stale context retains the session snapshot, but cannot make writes.
    assert_eq!(
        ctx.sessions("sign_out_all", &json!({}))?,
        err("SessionExpired")
    );
    assert_ne!(
        service.process(&identity(&same_owner))?["result"],
        anonymous()
    );
    for _ in 0..2 {
        let reply = service.process(&request("sign_out", &same_owner))?;
        assert_eq!(reply["result"], ok(json!({})));
        assert!(reply["cookies"].as_array().unwrap().iter().any(|c| {
            let field = c.as_str().unwrap();
            field.starts_with(SESSION) && field.ends_with("Max-Age=0")
        }));
    }
    assert_eq!(
        service.process(&identity(&same_owner))?["result"],
        anonymous()
    );
    assert_ne!(service.process(&identity(&foreign))?["result"], anonymous());
    Ok(())
}

#[test]
fn session_limit_evicts_least_recently_active_and_revoke_all_covers_remaining_devices() -> Result<()>
{
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let first = sign_in(&mut ctx, &user)?;
    service.db.write(|tx| {
        for _ in 0..64 {
            ctx.session = None;
            ctx.now += 1;
            ctx.finish_primary(tx, &user.id, false)?;
        }
        Ok(())
    })?;
    assert_eq!(service.process(&identity(&first))?["result"], anonymous());
    let last = bearer(&ctx);
    let reply = service.process(&request("sessions", last))?;
    assert_eq!(reply["result"]["value"].as_array().unwrap().len(), 64);
    let all = service.process(&request("sign_out_all", last))?;
    assert_eq!(all["result"], ok(json!({})));
    service.db.read(|tx| {
        assert!(tx.list::<Session>("sessions", "")?.is_empty());
        assert!(tx.list::<String>("devices", "")?.is_empty());
        Ok(())
    })
}

#[test]
fn idle_and_absolute_deadlines_are_both_enforced() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let cookie = sign_in(&mut ctx, &user)?;
    let lookup = digest(cookie.split_once('=').unwrap().1);
    let issued = ctx.now;
    ctx.now += ctx.config["idleTtlSeconds"].as_i64().unwrap() * 1000;
    ctx.restore_session(&lookup)?;
    assert!(ctx.session.is_none());
    ctx.now = issued;
    ctx.restore_session(&lookup)?;
    assert!(ctx.session.is_none(), "expired sessions stay revoked");
    let cookie = sign_in(&mut ctx, &user)?;
    let lookup = digest(cookie.split_once('=').unwrap().1);
    let absolute = ctx.session.as_ref().unwrap().expires_at_ms;
    while ctx.now < absolute - 86_400_000 {
        ctx.now += 86_400_000;
        ctx.restore_session(&lookup)?;
        assert!(ctx.session.is_some());
    }
    ctx.now = absolute;
    ctx.restore_session(&lookup)?;
    assert!(ctx.session.is_none());
    Ok(())
}

#[test]
fn resume_is_bound_to_initiating_flow_and_live_session() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let signed = service
        .db
        .write(|tx| ctx.finish_primary(tx, &user.id, false))?;
    let cookie = ctx
        .cookies
        .iter()
        .map(|c| c.split(';').next().unwrap())
        .collect::<Vec<_>>()
        .join("; ");
    service.db.write(|tx| ctx.set_resume(tx, &signed))?;
    assert_eq!(
        service.process(&request("resume", bearer(&ctx)))?["result"],
        anonymous()
    );
    let resume = request("resume", &cookie);
    assert_eq!(
        service.process(&resume)?["result"]["value"]["value"],
        signed["value"]
    );
    assert_eq!(service.process(&resume)?["result"], anonymous());
    service.db.write(|tx| {
        ctx.set_resume(tx, &signed)?;
        revoke_all(tx, &user.id)
    })?;
    assert_eq!(service.process(&resume)?["result"], err("SessionExpired"));
    Ok(())
}

#[tokio::test]
async fn password_capacity_exhaustion_does_not_block_identity_or_logout() -> Result<()> {
    let (_dir, service) = service()?;
    let (mut ctx, user) = account(&service)?;
    let cookie = sign_in(&mut ctx, &user)?;
    let _all = service.workers.acquire_many(4).await?;
    let reply = service.handle(request("sign_in", "")).await?;
    assert_eq!(reply["result"], limited(1));
    let reply = service.handle(identity(&cookie)).await?;
    assert_eq!(reply["result"]["value"]["value"], user.id);
    let reply = service.handle(request("sign_out", &cookie)).await?;
    assert_eq!(reply["result"], ok(json!({})));
    assert_eq!(
        service.handle(identity(&cookie)).await?["result"],
        anonymous()
    );
    Ok(())
}

#[test]
fn expiry_cleanup_and_failed_transaction_leave_no_stale_index_entries() -> Result<()> {
    let (_dir, service) = service()?;
    let failed: Result<()> = service.db.write(|tx| {
        tx.put("rows", "rolled-back", &42)?;
        anyhow::bail!("abort")
    });
    assert!(failed.is_err());
    service.db.write(|tx| {
        for i in 0..80 {
            tx.put_expiring("rows", &i.to_string(), &i, 1)?;
        }
        tx.put("rows", "1", &42)
    })?;
    for _ in 0..2 {
        service.db.write(|tx| {
            assert_eq!(tx.list::<i32>("rows", "")?, vec![("1".into(), 42)]);
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn invalid_or_retargeted_config_is_rejected() -> Result<()> {
    let (_dir, service) = service()?;
    let config = service.config.as_ref().clone();
    drop(service);
    for (key, value) in [
        ("origin", json!("https://other.test")),
        ("origin", json!("http://example.test")),
        ("origin", json!("https://example.test/")),
        ("prefix", json!("/auth/../app")),
        ("mfa", json!("off")),
        ("sessionTtlSeconds", json!(-1)),
        ("mailer", json!("relative-helper")),
        ("secret", json!("short")),
        ("secret", test_config()["secret"].clone()),
        ("unexpected", json!(true)),
    ] {
        let mut invalid = config.clone();
        invalid[key] = value;
        assert!(AuthService::open(invalid).is_err(), "{key}");
    }
    AuthService::open(config)?;
    Ok(())
}
