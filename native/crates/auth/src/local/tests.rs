use super::*;
use crate::test_context;

const EMAIL: &str = "reader@example.test";
const PASSWORD: &str = "A stable test passphrase";
const NEW: &str = "An independent replacement";

fn last_code() -> String {
    mail::OUTBOX.with_borrow(|outbox| outbox.last().unwrap()["code"].as_str().unwrap().to_owned())
}

fn signup(ctx: &mut Context) -> Result<Value> {
    let pending = handle(ctx, "begin_sign_up", &json!({"email":EMAIL}))?;
    let id = &pending["value"]["id"];
    Ok(json!({"challenge_id":id,"code":last_code(),"password":PASSWORD}))
}

fn reset(ctx: &mut Context) -> Result<Value> {
    let reply = handle(ctx, "request_password_reset", &json!({"email":EMAIL}))?;
    assert_eq!(reply, ok(json!({})));
    Ok(json!({"code":last_code(), "password":NEW}))
}

#[test]
fn one_mailbox_policy_for_login_registration_and_recovery() {
    assert_eq!(
        normalize_email("READER@Example.Test").as_deref(),
        Some(EMAIL)
    );
    for invalid in [
        "No domain",
        "a@local",
        "x@[192.0.2.1]",
        "A <x@y.net>",
        "a@example.test\nbcc:x@y.net",
        "x@ſite.test",
    ] {
        assert!(normalize_email(invalid).is_none(), "{invalid}");
    }
    assert_eq!(
        password::prepare("one two three cafe\u{301}"),
        password::prepare("one two three café")
    );
    assert_eq!(password::prepare("🔑🔑🔑🔑"), None);
    assert_eq!(password::prepare(&"x".repeat(1025)), None);
    for weak in [
        "passwordpassword",
        "123456789012345",
        "                   ",
        EMAIL,
    ] {
        assert!(!password::allowed(weak, EMAIL));
    }
    assert!(password::allowed(PASSWORD, EMAIL));
}

#[test]
fn mailbox_challenges_bind_flow_purpose_attempts_and_expiry() -> Result<()> {
    let mut ctx = test_context();
    let mut proof = signup(&mut ctx)?;
    let original = std::mem::replace(&mut ctx.binding, random_id());
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &proof)?,
        err("ExpiredChallenge")
    );
    ctx.binding = original;
    assert_eq!(
        handle(&mut ctx, "verify_email", &proof)?,
        err("ExpiredChallenge")
    );
    proof["password"] = json!("weak");
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &proof)?,
        err("PasswordRejected")
    );
    proof["code"] = json!("xxxxxxxx");
    for _ in 0..5 {
        assert_eq!(
            handle(&mut ctx, "complete_sign_up", &proof)?,
            err("InvalidCode")
        );
    }
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &proof)?,
        err("ExpiredChallenge")
    );
    let stale = signup(&mut ctx)?;
    ctx.now += WINDOW;
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &stale)?,
        err("ExpiredChallenge")
    );
    assert!(ctx.db.read(|tx| lookup(tx, EMAIL))?.is_none());
    Ok(())
}

#[test]
fn invite_is_consumed_with_the_new_account_and_cannot_be_replayed() -> Result<()> {
    let mut ctx = test_context();
    ctx.registration = "InviteOnly".into();
    ctx.config["invitations"] = json!([digest("invite")]);
    let action = "begin_sign_up";
    assert_eq!(
        handle(&mut ctx, action, &json!({"email":EMAIL}))?,
        err("RegistrationClosed")
    );
    let payload = json!({"email":EMAIL,"invitation":"invite"});
    let start = handle(&mut ctx, action, &payload)?;
    let request =
        json!({"challenge_id":start["value"]["id"],"code":last_code(),"password":PASSWORD});
    let result = handle(&mut ctx, "complete_sign_up", &request)?;
    assert_eq!(result["value"]["$variant"], "SignedIn");
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &request)?,
        err("ExpiredChallenge")
    );
    assert_eq!(
        handle(&mut ctx, action, &payload)?,
        err("RegistrationClosed")
    );
    let user = ctx.db.read(|tx| lookup(tx, EMAIL))?.unwrap();
    assert!(user.password_hash.unwrap().starts_with("$argon2id$"));
    Ok(())
}

#[test]
fn reset_invalidates_older_mail_and_never_creates_federated_passwords() -> Result<()> {
    let mut ctx = test_context();
    let user = User::new(Some(EMAIL.into()), None, ctx.now);
    ctx.db.write(|tx| {
        tx.put("users", &user.id, &user)?;
        tx.put("emails", EMAIL, &user.id)
    })?;
    let request = reset(&mut ctx)?;
    assert_eq!(
        handle(&mut ctx, "reset_password", &request)?,
        err("InvalidCode")
    );
    assert!(
        ctx.db
            .read(|tx| lookup(tx, EMAIL))?
            .unwrap()
            .password_hash
            .is_none()
    );

    let mut ctx = test_context();
    let signup = signup(&mut ctx)?;
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &signup)?["value"]["$variant"],
        "SignedIn"
    );
    ctx.config["verifyEmailOnSignIn"] = json!(true);
    let mail = handle(
        &mut ctx,
        "sign_in",
        &json!({"identifier":EMAIL,"password":PASSWORD}),
    )?;
    assert_eq!(mail["value"]["$variant"], "VerifyEmail");
    let proof = json!({"challenge_id":mail["value"]["challenge_id"],"code":last_code()});
    let old = reset(&mut ctx)?;
    let current = reset(&mut ctx)?;
    assert_eq!(handle(&mut ctx, "reset_password", &current)?, ok(json!({})));
    assert_eq!(
        handle(&mut ctx, "reset_password", &current)?,
        err("ExpiredChallenge")
    );
    assert_eq!(
        handle(&mut ctx, "verify_email", &proof)?,
        err("ExpiredChallenge")
    );
    assert_eq!(
        handle(&mut ctx, "reset_password", &old)?,
        err("InvalidCode")
    );
    let user = ctx.db.read(|tx| lookup(tx, EMAIL))?.unwrap();
    assert!(password::verify(NEW, user.password_hash.as_deref())?);
    Ok(())
}

#[test]
fn mail_throttles_across_cookie_changes() -> Result<()> {
    let mut ctx = test_context();
    for _ in 0..5 {
        ctx.binding = random_id();
        signup(&mut ctx)?;
    }
    let blocked = handle(
        &mut ctx,
        "request_password_reset",
        &json!({"email":"Reader@example.test"}),
    )?;
    assert_eq!(blocked["error"]["$variant"], "RateLimited");
    Ok(())
}

fn other_device(ctx: &Context) -> Context {
    let mut other = test_context();
    other.db = ctx.db.clone();
    other.config = ctx.config.clone();
    other
}

fn registered() -> Result<Context> {
    let mut ctx = test_context();
    let request = signup(&mut ctx)?;
    assert_eq!(
        handle(&mut ctx, "complete_sign_up", &request)?["value"]["$variant"],
        "SignedIn"
    );
    Ok(ctx)
}

#[test]
fn concurrent_claims_commit_exactly_one_local_account() -> Result<()> {
    let mut left = test_context();
    let mut right = other_device(&left);
    let first = signup(&mut left)?;
    let second = signup(&mut right)?;
    let gate = std::sync::Barrier::new(2);
    let (a, b) = std::thread::scope(|scope| {
        let a = scope.spawn(|| {
            gate.wait();
            handle(&mut left, "complete_sign_up", &first)
        });
        gate.wait();
        let b = handle(&mut right, "complete_sign_up", &second);
        (a.join().unwrap(), b)
    });
    let mut results = [a?, b?];
    results.sort_by_key(|v| v["$variant"] == "Ok");
    assert_eq!(results[0], err("Conflict"));
    assert_eq!(results[1]["value"]["$variant"], "SignedIn");
    assert_eq!(left.db.read(|tx| tx.list::<User>("users", ""))?.len(), 1);
    Ok(())
}

fn pending_login(ctx: &mut Context, action: &str) -> Result<Value> {
    let login = json!({"password":PASSWORD, "identifier":EMAIL});
    let result = handle(ctx, action, &login)?;
    assert_eq!(result["value"]["$variant"], "VerifyEmail");
    Ok(json!({"challenge_id":result["value"]["challenge_id"],"code":last_code()}))
}

#[test]
fn completing_emailed_primary_proof_rotates_once_and_never_counts_as_mfa() -> Result<()> {
    let mut ctx = registered()?;
    ctx.config["verifyEmailOnSignIn"] = json!(true);
    let before = ctx.session.clone().unwrap();
    let proof = pending_login(&mut ctx, "reauthenticate")?;
    let result = handle(&mut ctx, "verify_email", &proof)?;
    assert_eq!(result["value"]["$variant"], "SignedIn");
    assert!(!ctx.db.read(|tx| ctx.session_active(tx, &before))?);
    assert_eq!(
        handle(&mut ctx, "verify_email", &proof)?,
        err("ExpiredChallenge")
    );
    ctx.mfa_required = true;
    let proof = pending_login(&mut ctx, "sign_in")?;
    let result = handle(&mut ctx, "verify_email", &proof)?;
    assert_eq!(result["value"]["$variant"], "EnrollFactor");
    assert!(ctx.session.is_none());
    Ok(())
}

#[test]
fn email_reauthentication_requires_the_original_active_session_twice() -> Result<()> {
    let mut ctx = registered()?;
    let mut other = other_device(&ctx);
    let signin = json!({"identifier":EMAIL,"password":PASSWORD});
    assert_eq!(
        handle(&mut other, "sign_in", &signin)?["value"]["$variant"],
        "SignedIn"
    );
    ctx.config["verifyEmailOnSignIn"] = json!(true);
    let proof = pending_login(&mut ctx, "reauthenticate")?;
    // Even a second valid session for this user cannot finish the original proof.
    other.binding.clone_from(&ctx.binding);
    assert_eq!(
        handle(&mut other, "verify_email", &proof)?,
        err("SessionExpired")
    );
    let proof = pending_login(&mut ctx, "reauthenticate")?;
    let revoke = json!({"id":ctx.session.as_ref().unwrap().id});
    assert_eq!(other.sessions("revoke_session", &revoke)?, ok(json!({})));
    // The request's session may have been revoked during password hashing.
    assert_eq!(
        handle(&mut ctx, "reauthenticate", &signin)?,
        err("SessionExpired")
    );
    assert_eq!(
        handle(&mut ctx, "verify_email", &proof)?,
        err("SessionExpired")
    );
    Ok(())
}

#[test]
fn logout_discards_email_steps_locally_and_across_devices() -> Result<()> {
    let mut ctx = registered()?;
    ctx.config["verifyEmailOnSignIn"] = json!(true);
    let mut other = other_device(&ctx);
    let proof = pending_login(&mut other, "sign_in")?;
    assert_eq!(other.sessions("sign_out", &json!({}))?, ok(json!({})));
    assert_eq!(
        handle(&mut other, "verify_email", &proof)?,
        err("ExpiredChallenge")
    );
    let proof = pending_login(&mut other, "sign_in")?;
    assert_eq!(ctx.sessions("sign_out_all", &json!({}))?, ok(json!({})));
    assert_eq!(
        handle(&mut other, "verify_email", &proof)?,
        err("ExpiredChallenge")
    );
    Ok(())
}

#[test]
fn password_change_requires_current_password_and_action_bound_mfa() -> Result<()> {
    let mut ctx = registered()?;
    let request = json!({"current":PASSWORD,"new_password":NEW});
    let wrong = json!({"current":NEW,"new_password":NEW});
    assert_eq!(change(&mut ctx, &wrong)?, err("InvalidCredentials"));
    let enrollment = mfa::handle(&mut ctx, "begin_totp", &json!({}))?;
    let setup = &enrollment["value"];
    let otp = totp_rs::TOTP::from_url(field(setup, "uri")?)?;
    let code = otp.generate(ctx.now as u64 / 1000);
    let confirm = json!({"setup_id":setup["setup_id"],"code":code});
    let result = mfa::handle(&mut ctx, "confirm_totp", &confirm)?;
    assert_eq!(result["value"]["next"]["$variant"], "SignedIn");
    let challenge = change(&mut ctx, &request)?;
    assert_eq!(challenge["error"]["$variant"], "StepUpRequired");
    ctx.now += 30_000;
    let code = otp.generate(ctx.now as u64 / 1000);
    let verify = json!({"challenge_id":challenge["error"]["challenge"]["id"],"code":code});
    let result = mfa::handle(&mut ctx, "verify_totp", &verify)?;
    assert_eq!(result["value"]["$variant"], "SignedIn");
    assert_eq!(change(&mut ctx, &request)?, ok(json!({})));
    assert!(ctx.session.is_none());
    let login = json!({"identifier":EMAIL,"password":NEW});
    assert_eq!(
        handle(&mut ctx, "sign_in", &login)?["value"]["$variant"],
        "VerifyFactor"
    );
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn trusted_hooks_receive_only_json_on_stdin_and_fail_closed() -> Result<()> {
    // Exercise the same blocking-worker boundary as AuthService::handle.
    tokio::task::spawn_blocking(|| -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let mut ctx = test_context();
        let dir = tempfile::tempdir()?;
        let hook = dir.path().join("resolver");
        std::fs::write(
            &hook,
            r#"#!/bin/sh
IFS= read -r request || exit 1
[ "$request" = '{"identifier":"reader"}' ] || exit 1
printf '"reader@example.test"'
"#,
        )?;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o700))?;
        ctx.config["identifierResolver"] = json!(hook);
        assert_eq!(mail::resolve(&ctx, "reader")?.as_deref(), Some(EMAIL));
        assert!(mail::resolve(&ctx, "unknown").is_err());
        ctx.config["identifierResolver"] = json!("/bin/cat");
        assert!(mail::resolve(&ctx, "reader").is_err());
        ctx.config["mailer"] = json!("relative");
        let request = json!({"email":EMAIL});
        assert_eq!(
            handle(&mut ctx, "begin_sign_up", &request)?,
            err("Unavailable")
        );
        assert!(
            ctx.db
                .read(|tx| tx.list::<Challenge>(TABLE, ""))?
                .is_empty()
        );
        Ok(())
    })
    .await?
}
