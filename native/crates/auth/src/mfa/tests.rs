use super::*;
use crate::test_context;
use totp_rs::TOTP as Authenticator;

fn account(ctx: &Context) -> Result<String> {
    let user = User::new(
        Some("alice@example.test".into()),
        Some("local".into()),
        ctx.now,
    );
    ctx.db.write(|tx| tx.put("users", &user.id, &user))?;
    Ok(user.id)
}

fn primary(ctx: &mut Context, user: &str) -> Result<Value> {
    let result = ctx
        .db
        .clone()
        .write(|tx| ctx.finish_primary(tx, user, false))?;
    assert_eq!(result["$variant"], "Ok");
    Ok(result["value"].clone())
}

fn code(otp: &Authenticator, ctx: &Context) -> String {
    otp.generate(ctx.now as u64 / 1000)
}

fn setup(ctx: &mut Context) -> Result<(Authenticator, Value)> {
    let start = begin(ctx)?;
    let setup = &start["value"];
    let otp = Authenticator::from_url(field(setup, "uri")?)?;
    let proof = json!({"setup_id":setup["setup_id"],"code":code(&otp,ctx)});
    Ok((otp, proof))
}

#[test]
fn seed_is_bound_to_the_user_and_factor() -> Result<()> {
    let mut ctx = test_context();
    let (mut factor, uri) = totp::Factor::begin(&ctx, "user")?;
    let otp = Authenticator::from_url(uri)?;
    let valid = code(&otp, &ctx);
    assert!(factor.accept(&ctx, "other-user", &valid).is_err());
    let id = std::mem::replace(&mut factor.id, random_id());
    assert!(factor.accept(&ctx, "user", &valid).is_err());
    factor.id = id;
    assert!(factor.accept(&ctx, "user", &valid)?);
    assert!(!factor.accept(&ctx, "user", &valid)?);
    ctx.now += 90_000;
    assert!(factor.accept(&ctx, "user", &code(&otp, &ctx))?);
    ctx.now -= 90_000;
    assert!(!factor.accept(&ctx, "user", &valid)?);
    Ok(())
}

#[test]
fn optional_setup_cannot_outlive_reauthentication_or_revocation() -> Result<()> {
    let mut ctx = test_context();
    let user = account(&ctx)?;
    assert_eq!(primary(&mut ctx, &user)?["$variant"], "SignedIn");
    ctx.now += 290_000;
    let (_, proof) = setup(&mut ctx)?;
    ctx.now += 10_000;
    assert_eq!(confirm(&mut ctx, &proof)?, err("ExpiredChallenge"));
    assert_eq!(begin(&mut ctx)?, err("Forbidden"));
    primary(&mut ctx, &user)?;
    let (_, proof) = setup(&mut ctx)?;
    ctx.db.write(|tx| revoke_all(tx, &user))?;
    assert_eq!(confirm(&mut ctx, &proof)?, err("ExpiredChallenge"));
    assert_eq!(begin(&mut ctx)?, err("SessionExpired"));
    Ok(())
}

#[test]
fn required_enrollment_replay_and_action_bound_management() -> Result<()> {
    let mut ctx = test_context();
    ctx.mfa_required = true;
    let user = account(&ctx)?;
    assert_eq!(primary(&mut ctx, &user)?["$variant"], "EnrollFactor");
    let (otp, proof) = setup(&mut ctx)?;
    assert!(ctx.session.is_none());
    assert_eq!(
        handle(&mut ctx, "factors", &json!({}))?,
        err("SessionExpired")
    );
    let binding = std::mem::replace(&mut ctx.binding, random_id());
    assert_eq!(confirm(&mut ctx, &proof)?, err("ExpiredChallenge"));
    ctx.binding = binding;
    let bad = json!({"setup_id":proof["setup_id"],"code":"x"});
    assert_eq!(confirm(&mut ctx, &bad)?, err("InvalidCode"));
    assert!(!ctx.db.read(|tx| has_factor(tx, &user))?);
    let enrollment = confirm(&mut ctx, &proof)?;
    assert_eq!(enrollment["value"]["next"]["$variant"], "SignedIn");
    assert_eq!(confirm(&mut ctx, &proof)?, err("ExpiredChallenge"));
    let codes = &enrollment["value"]["recovery_codes"];
    let hashes = ctx
        .db
        .read(|tx| tx.get::<Vec<String>>("mfa_recovery", &user))?
        .unwrap();
    assert!(hashes.iter().all(|hash| hash.starts_with("$argon2id$")));
    assert_eq!(hashes.len(), codes.as_array().unwrap().len());
    let factors = handle(&mut ctx, "factors", &json!({}))?;
    let id = field(&factors["value"][0], "id")?;
    assert_eq!(remove(&mut ctx, id)?, err("Forbidden"));

    let challenge = primary(&mut ctx, &user)?;
    assert!(ctx.session.is_none());
    assert_eq!(challenge["$variant"], "VerifyFactor");
    let mut login = json!({"challenge_id":challenge["challenge"]["id"],"code":proof["code"]});
    assert_eq!(verify(&mut ctx, &login)?, err("InvalidCode"));
    ctx.now += 90_000;
    login["code"] = json!(code(&otp, &ctx));
    assert_eq!(verify(&mut ctx, &login)?["value"]["$variant"], "SignedIn");
    assert_eq!(verify(&mut ctx, &login)?, err("ExpiredChallenge"));

    // Optional policy still requires the enrolled factor before any change.
    ctx.mfa_required = false;
    let remove_challenge = remove(&mut ctx, id)?;
    assert_eq!(remove_challenge["error"]["$variant"], "StepUpRequired");
    let challenge_id = &remove_challenge["error"]["challenge"]["id"];
    let recovery = json!({"challenge_id":challenge_id,"code":codes[0]});
    assert_eq!(recovery::consume(&mut ctx, &recovery)?, err("Forbidden"));
    ctx.now += 90_000;
    let step = json!({"challenge_id":challenge_id,"code":code(&otp,&ctx)});
    assert_eq!(verify(&mut ctx, &step)?["value"]["$variant"], "SignedIn");
    assert_eq!(
        recovery::regenerate(&mut ctx)?["error"]["$variant"],
        "StepUpRequired"
    );
    assert_eq!(remove(&mut ctx, id)?, ok(json!({})));
    assert!(!ctx.db.read(|tx| has_factor(tx, &user))?);
    assert!(!ctx.db.read(|tx| recovery::has_codes(tx, &user))?);
    Ok(())
}

#[test]
fn recovery_is_single_use_and_replaces_lost_credentials_only_after_proof() -> Result<()> {
    let mut ctx = test_context();
    let user = account(&ctx)?;
    let (factor, _) = totp::Factor::begin(&ctx, &user)?;
    let recovery = format!("1-{}", random_id());
    let hashed = local::password::hash(&recovery)?;
    ctx.db.write(|tx| {
        tx.put(TOTP, &format!("{user}:{}", factor.id), &factor)?;
        tx.put("mfa_recovery", &user, &[hashed])
    })?;
    let challenge = primary(&mut ctx, &user)?;
    let mut payload = json!({"challenge_id":challenge["challenge"]["id"],"code":recovery});
    let replaced = recovery::consume(&mut ctx, &payload)?;
    assert_eq!(replaced["value"]["$variant"], "EnrollFactor");
    assert!(ctx.session.is_none());
    assert_eq!(
        recovery::consume(&mut ctx, &payload)?,
        err("ExpiredChallenge")
    );
    assert!(ctx.db.read(|tx| has_factor(tx, &user))?);
    let binding = std::mem::replace(&mut ctx.binding, random_id());
    let other = primary(&mut ctx, &user)?;
    assert_eq!(other["$variant"], "VerifyFactor");
    payload["challenge_id"] = other["challenge"]["id"].clone();
    assert_eq!(recovery::consume(&mut ctx, &payload)?, err("InvalidCode"));
    for _ in 0..6 {
        assert_eq!(verify(&mut ctx, &payload)?, err("InvalidCode"));
    }
    assert_eq!(verify(&mut ctx, &payload)?, limited());
    let other_binding = std::mem::replace(&mut ctx.binding, binding);
    let (_, proof) = setup(&mut ctx)?;
    assert_eq!(
        confirm(&mut ctx, &proof)?["value"]["next"]["$variant"],
        "SignedIn"
    );
    let factors = ctx.db.read(|tx| factor_list(tx, &user))?;
    assert_eq!(factors.len(), 1);
    assert_ne!(factors[0]["id"], factor.id);
    assert!(ctx.db.read(|tx| recovery::has_codes(tx, &user))?);
    ctx.binding = other_binding;
    assert_eq!(verify(&mut ctx, &payload)?, err("ExpiredChallenge"));
    Ok(())
}

#[test]
fn regenerating_codes_consumes_the_step_up_and_invalidates_the_old_set() -> Result<()> {
    let mut ctx = test_context();
    let user = account(&ctx)?;
    let (factor, uri) = totp::Factor::begin(&ctx, &user)?;
    let otp = Authenticator::from_url(uri)?;
    let old = format!("1-{}", random_id());
    let hashed = local::password::hash(&old)?;
    ctx.db.clone().write(|tx| {
        tx.put(TOTP, &format!("{user}:{}", factor.id), &factor)?;
        tx.put("mfa_recovery", &user, &[hashed])?;
        ctx.issue_session(tx, &user, true, None)
    })?;
    let start = recovery::regenerate(&mut ctx)?;
    assert_eq!(start["error"]["$variant"], "StepUpRequired");
    let challenge = &start["error"]["challenge"]["id"];
    let proof = json!({"challenge_id":challenge,"code":code(&otp,&ctx)});
    verify(&mut ctx, &proof)?;
    let step_up = ctx.session.clone().unwrap();
    let replacement = recovery::regenerate(&mut ctx)?;
    assert_eq!(replacement["$variant"], "Ok");
    assert!(!ctx.db.read(|tx| ctx.session_active(tx, &step_up))?);
    assert_eq!(
        recovery::regenerate(&mut ctx)?["error"]["$variant"],
        "StepUpRequired"
    );
    let login = primary(&mut ctx, &user)?;
    let mut proof = json!({"challenge_id":login["challenge"]["id"],"code":old});
    assert_eq!(recovery::consume(&mut ctx, &proof)?, err("InvalidCode"));
    proof["code"] = replacement["value"][0].clone();
    assert_eq!(
        recovery::consume(&mut ctx, &proof)?["value"]["$variant"],
        "EnrollFactor"
    );
    Ok(())
}
