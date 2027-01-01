use super::*;
use webauthn_authenticator_rs::{prelude::WebauthnAuthenticator, softpasskey::SoftPasskey};
use webauthn_rs::prelude::{CreationChallengeResponse, RequestChallengeResponse};

const ORIGIN: &str = "https://example.test";
const LOGIN: &str = "sign_in_with_passkey";

fn begin(ctx: &mut Context, body: Value) -> Result<Value> {
    let reply = handle(ctx, "passkey_start", &body)?;
    assert_eq!(reply["$variant"], "Ok", "{reply}");
    Ok(reply["value"].clone())
}

struct Device {
    token: SoftPasskey,
    id: String,
    handle: Vec<u8>,
}

impl Device {
    fn register(ctx: &mut Context) -> Result<(Self, Value)> {
        let create = begin(ctx, json!({"purpose":"enroll_passkey","label":"Laptop"}))?;
        let selection = &create["publicKey"]["authenticatorSelection"];
        assert_eq!(selection["userVerification"], "required");
        assert_eq!(selection["residentKey"], "preferred");
        let options = CreationChallengeResponse::deserialize(&create)?;
        let handle = options.public_key.user.id.clone();
        let mut token = SoftPasskey::new(true);
        let registration = token
            .do_registration(Url::parse(ORIGIN)?, options)
            .expect("register test device");
        let payload = json!({"ceremony_id":create["ceremony_id"], "credential":registration});
        Ok((
            Self {
                token,
                id: registration.id,
                handle,
            },
            payload,
        ))
    }

    fn assertion(&mut self, mut start: Value, origin: &str) -> Result<Value> {
        // SoftPasskey is a non-resident token. Emulate the account chooser
        // locally, supplying the stored handle only on discoverable login.
        let allow = json!([{"type":"public-key","id":self.id}]);
        let discoverable = start["publicKey"]["allowCredentials"] == json!([]);
        if discoverable {
            start["publicKey"]["allowCredentials"] = allow;
        } else {
            assert_eq!(start["publicKey"]["allowCredentials"], allow);
        }
        let options = RequestChallengeResponse::deserialize(&start)?;
        let mut credential = self
            .token
            .do_authentication(Url::parse(origin)?, options)
            .expect("sign assertion");
        if discoverable {
            credential.response.user_handle = Some(self.handle.clone());
        }
        Ok(json!({"ceremony_id":start["ceremony_id"], "credential":credential}))
    }

    fn login(&mut self, ctx: &mut Context) -> Result<Value> {
        let start = begin(ctx, json!({"purpose":LOGIN}))?;
        assert_eq!(start["publicKey"]["userVerification"], "required");
        assert_eq!(start["publicKey"]["allowCredentials"], json!([]));
        self.assertion(start, ORIGIN)
    }
}

fn primary(ctx: &mut Context) -> Result<String> {
    let user = User::new(None, None, ctx.now);
    ctx.mfa_required = true;
    let reply = ctx.db.clone().write(|tx| {
        tx.put("users", &user.id, &user)?;
        ctx.finish_primary(tx, &user.id, false)
    })?;
    assert_eq!(reply["value"]["$variant"], "EnrollFactor");
    assert!(ctx.session.is_none());
    Ok(user.id)
}

#[test]
fn passkeys_require_an_enabled_relying_party() -> Result<()> {
    let mut ctx = crate::test_context();
    ctx.config["origin"] = json!("http://localhost:8080");
    assert!(enabled(&ctx));
    ctx.config["origin"] = json!("http://127.0.0.1:8080");
    assert!(!enabled(&ctx));
    ctx.config["origin"] = json!(ORIGIN);
    ctx.config["passkeys"] = json!(false);
    assert_eq!(
        handle(&mut ctx, "passkey_start", &json!({"purpose":LOGIN}))?,
        err("Unsupported")
    );
    Ok(())
}

#[test]
fn registration_needs_live_authorization_and_matching_browser() -> Result<()> {
    let mut ctx = crate::test_context();
    let enroll = json!({"purpose":"enroll_passkey","label":"Laptop"});
    assert_eq!(
        handle(&mut ctx, "passkey_start", &enroll)?,
        err("SessionExpired")
    );
    let user = primary(&mut ctx)?;
    let (_, payload) = Device::register(&mut ctx)?;
    let binding = std::mem::replace(&mut ctx.binding, random_id());
    assert_eq!(
        handle(&mut ctx, "enroll_passkey", &payload)?,
        err("ExpiredChallenge")
    );
    ctx.binding = binding;
    ctx.db.write(|tx| mfa::revoke(tx, &user))?;
    assert_eq!(
        handle(&mut ctx, "enroll_passkey", &payload)?,
        err("ExpiredChallenge")
    );
    assert!(ctx.db.read(|tx| factors(tx, &user))?.is_empty());
    assert!(ctx.session.is_none());
    Ok(())
}

#[test]
fn passkey_supports_login_second_factor_and_scoped_step_up() -> Result<()> {
    let mut ctx = crate::test_context();
    let user = primary(&mut ctx)?;
    let (mut device, payload) = Device::register(&mut ctx)?;
    let reply = handle(&mut ctx, "enroll_passkey", &payload)?;
    assert_eq!(reply["value"]["next"]["session"]["user_id"], user);
    assert!(
        !reply["value"]["recovery_codes"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let factors = ctx.db.read(|tx| factors(tx, &user))?;
    assert_eq!(factors[0]["label"], "Laptop");
    assert_eq!(factors[0]["kind"]["$variant"], "Passkey");

    ctx.session = None;
    let challenge = ctx
        .db
        .clone()
        .write(|tx| ctx.finish_primary(tx, &user, false))?;
    assert_eq!(challenge["value"]["$variant"], "VerifyFactor");
    let begin_verify = |ctx: &mut Context, challenge: &Value| {
        begin(
            ctx,
            json!({"purpose":"verify_passkey","challenge_id":challenge["id"]}),
        )
    };
    let verification = begin_verify(&mut ctx, &challenge["value"]["challenge"])?;
    assert_eq!(verification["publicKey"]["userVerification"], "required");
    let assertion = device.assertion(verification, ORIGIN)?;
    let verified = handle(&mut ctx, "verify_passkey", &assertion)?;
    assert_eq!(verified["value"]["session"]["user_id"], user);
    assert_eq!(
        handle(&mut ctx, "verify_passkey", &assertion)?,
        err("ExpiredChallenge")
    );

    let enroll = json!({"purpose":"enroll_passkey","label":"Phone"});
    let step = handle(&mut ctx, "passkey_start", &enroll)?;
    assert_eq!(step["error"]["$variant"], "StepUpRequired");
    let verification = begin_verify(&mut ctx, &step["error"]["challenge"])?;
    let assertion = device.assertion(verification, ORIGIN)?;
    let result = handle(&mut ctx, "verify_passkey", &assertion)?;
    assert_eq!(result["value"]["session"]["user_id"], user);
    let second = begin(&mut ctx, enroll)?;
    assert_eq!(
        second["publicKey"]["excludeCredentials"][0]["id"],
        device.id
    );

    ctx.session = None;
    let assertion = device.login(&mut ctx)?;
    let login = handle(&mut ctx, LOGIN, &assertion)?;
    assert_eq!(login["value"]["session"]["user_id"], user);
    assert!(ctx.session.as_ref().unwrap().mfa_at_ms.is_some());
    Ok(())
}

#[test]
fn login_rejects_expired_misbound_unverified_and_revoked_credentials() -> Result<()> {
    let mut ctx = crate::test_context();
    let user = primary(&mut ctx)?;
    let (mut device, payload) = Device::register(&mut ctx)?;
    assert_eq!(
        handle(&mut ctx, "enroll_passkey", &payload)?["$variant"],
        "Ok"
    );
    ctx.session = None;
    let expired = device.login(&mut ctx)?;
    ctx.now += TIMEOUT.as_millis() as i64;
    assert_eq!(handle(&mut ctx, LOGIN, &expired)?, err("ExpiredChallenge"));
    let wrong_purpose = device.login(&mut ctx)?;
    assert_eq!(
        handle(&mut ctx, "verify_passkey", &wrong_purpose)?,
        err("ExpiredChallenge")
    );
    // Replacing the outer ceremony ID cannot rebind a signed challenge.
    let mut replay = device.login(&mut ctx)?;
    replay["ceremony_id"] = begin(&mut ctx, json!({"purpose":LOGIN}))?["ceremony_id"].clone();
    assert_eq!(handle(&mut ctx, LOGIN, &replay)?, err("InvalidCredentials"));
    let mut missing = device.login(&mut ctx)?;
    missing["credential"]["response"]["userHandle"] = Value::Null;
    assert_eq!(
        handle(&mut ctx, LOGIN, &missing)?,
        err("InvalidCredentials")
    );
    let mut assertion = device.login(&mut ctx)?;
    assertion["credential"]["response"]["userHandle"] = json!(random_id());
    assert_eq!(
        handle(&mut ctx, LOGIN, &assertion)?,
        err("InvalidCredentials")
    );
    let start = begin(&mut ctx, json!({"purpose":LOGIN}))?;
    let assertion = device.assertion(start, "https://sub.example.test")?;
    assert_eq!(
        handle(&mut ctx, LOGIN, &assertion)?,
        err("InvalidCredentials")
    );
    let mut no_uv = begin(&mut ctx, json!({"purpose":LOGIN}))?;
    no_uv["publicKey"]["userVerification"] = json!("preferred");
    let assertion = device.assertion(no_uv, ORIGIN)?;
    assert_eq!(
        handle(&mut ctx, LOGIN, &assertion)?,
        err("InvalidCredentials")
    );
    let assertion = device.login(&mut ctx)?;
    ctx.db.write(|tx| {
        let id = factors(tx, &user)?[0]["id"].as_str().unwrap().to_owned();
        assert!(remove(tx, &user, &id)?);
        Ok(())
    })?;
    assert_eq!(
        handle(&mut ctx, LOGIN, &assertion)?,
        err("InvalidCredentials")
    );
    assert!(ctx.session.is_none());
    Ok(())
}
