//! A local issuer at the HTTP transport boundary. Discovery, PKCE, JWT
//! verification and callback handling all use the production OIDC client.
use super::*;
use crate::{User, test_context};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::{Signer, SigningKey};
use std::collections::HashMap;

const ISSUER: &str = "https://id.example.test";
const PATH: &str = "/auth/oidc/test/callback";

fn context() -> Context {
    let mut ctx = test_context();
    ctx.config["oidc"] = json!({"test":{
        "issuer":ISSUER, "clientId":"app", "clientSecret":"secret",
        "trustedAcr":["strong"], "requiredAmr":["pwd","otp"]
    }});
    validate(&ctx.config).unwrap();
    ctx
}

#[derive(Default)]
struct Issuer {
    callback: Value,
    claims: Value,
    challenge: String,
    invalid_signature: bool,
}

impl Issuer {
    fn begin(ctx: &mut Context, action: &str, input: Value) -> Self {
        let provider = serde_json::from_value(ctx.config["oidc"]["test"].clone()).unwrap();
        let result = dispatch(ctx, action, "test", &input, &provider, &Self::default()).unwrap();
        let location = result["value"]["location"]
            .as_str()
            .expect("authorization URL");
        let url = Url::parse(location).unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(url.origin().ascii_serialization(), ISSUER);
        assert_eq!(
            params["redirect_uri"],
            format!("https://example.test{PATH}")
        );
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(params["response_type"], "code");
        if action != "sign_in_with" {
            assert_eq!(params["prompt"], "login");
            assert_eq!(params["max_age"], "0");
        }
        let now = ctx.now / 1000;
        Self {
            callback: json!({"state":params["state"],"code":"single-use","iss":ISSUER}),
            claims: json!({"iss":ISSUER, "aud":"app", "sub":"alice", "iat":now,
                "auth_time":now, "exp":now+120, "nonce":params["nonce"]}),
            challenge: params["code_challenge"].to_string(),
            invalid_signature: false,
        }
    }

    fn login(ctx: &mut Context) -> Self {
        Self::begin(ctx, "sign_in_with", json!({}))
    }

    fn finish(&self, ctx: &mut Context) -> Value {
        let provider = serde_json::from_value(ctx.config["oidc"]["test"].clone()).unwrap();
        ctx.path = PATH.to_owned();
        ctx.redirect = None;
        dispatch(
            ctx,
            "oidc_callback",
            "test",
            &self.callback,
            &provider,
            self,
        )
        .unwrap()
    }

    fn token(&self, key: &SigningKey) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"EdDSA","kid":"fixture"}"#);
        let payload = URL_SAFE_NO_PAD.encode(self.claims.to_string());
        let input = format!("{header}.{payload}");
        let mut signature = key.sign(input.as_bytes()).to_bytes();
        if self.invalid_signature {
            signature[0] ^= 1;
        }
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
}

impl SyncHttpClient for Issuer {
    type Error = std::io::Error;
    fn call(&self, req: HttpRequest) -> Result<HttpResponse, Self::Error> {
        let key = SigningKey::from_bytes(&[7; 32]);
        let value = match req.uri().path() {
            "/.well-known/openid-configuration" => json!({
                "issuer":ISSUER, "authorization_endpoint":format!("{ISSUER}/authorize"),
                "token_endpoint":format!("{ISSUER}/token"), "jwks_uri":format!("{ISSUER}/keys"),
                "response_types_supported":["code"],"subject_types_supported":["public"],
                "id_token_signing_alg_values_supported":["EdDSA"]
            }),
            "/keys" => json!({"keys":[{"kty":"OKP","kid":"fixture","crv":"Ed25519",
                "use":"sig","alg":"EdDSA","x":URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes())}]}),
            "/token" => {
                assert_eq!(req.method(), "POST");
                assert!(req.headers().contains_key("authorization"));
                let params: HashMap<_, _> = url::form_urlencoded::parse(req.body()).collect();
                assert_eq!(params["code"], "single-use");
                assert_eq!(digest(&params["code_verifier"]), self.challenge);
                assert_eq!(
                    params["redirect_uri"],
                    format!("https://example.test{PATH}")
                );
                json!({"access_token":"private","token_type":"Bearer","id_token":self.token(&key)})
            }
            path => panic!("Unexpected issuer request {path}"),
        };
        Ok(http::Response::builder()
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&value).unwrap())
            .unwrap())
    }
}

#[test]
fn signup_binds_state_to_browser_and_issuer_and_rejects_replay() {
    let mut ctx = context();
    let mut issuer = Issuer::login(&mut ctx);
    issuer.claims["email"] = json!("Alice@Example.test");
    issuer.claims["email_verified"] = json!(true);
    let binding = std::mem::replace(&mut ctx.binding, crate::random_id());
    assert_eq!(issuer.finish(&mut ctx), err("ExpiredChallenge"));
    ctx.binding = binding;
    issuer.callback["iss"] = json!("https://other.test");
    assert_eq!(issuer.finish(&mut ctx), err("ExpiredChallenge"));
    issuer.callback["iss"] = json!(ISSUER);
    let state = issuer.callback["state"].take();
    issuer.callback["state"] = json!("forged");
    assert_eq!(issuer.finish(&mut ctx), err("ExpiredChallenge"));
    issuer.callback["state"] = state;
    let result = issuer.finish(&mut ctx);
    assert_eq!(result["value"]["$variant"], "SignedIn", "{result}");
    assert_eq!(ctx.redirect.as_deref(), Some("/"));
    let id = ctx.session.as_ref().unwrap().user_id.clone();
    let owner = ctx
        .db
        .read(|tx| tx.get::<String>("emails", "alice@example.test"))
        .unwrap();
    assert_eq!(owner, Some(id.clone()));
    assert_eq!(issuer.finish(&mut ctx), err("ExpiredChallenge"));
    let pending = ctx
        .db
        .read(|tx| tx.get::<Value>("resume", &ctx.binding))
        .unwrap();
    assert_eq!(pending, Some(result));
    // A repeat sign-in cannot change the profile, and ignores signup policy.
    ctx.registration = "Closed".into();
    let mut issuer = Issuer::login(&mut ctx);
    issuer.claims["email"] = json!("unverified@example.test");
    let result = issuer.finish(&mut ctx);
    assert_eq!(result["value"]["session"]["user_id"], id);
    let user = ctx
        .db
        .read(|tx| tx.get::<User>("users", &id))
        .unwrap()
        .unwrap();
    assert_eq!(user.email.as_deref(), Some("alice@example.test"));
    let mut issuer = Issuer::login(&mut ctx);
    issuer.claims["sub"] = json!("other");
    assert_eq!(issuer.finish(&mut ctx), err("RegistrationClosed"));
}

#[test]
fn simultaneous_signups_for_one_subject_converge() {
    let mut first = context();
    let mut second = context();
    second.db = first.db.clone();
    second.config = first.config.clone();
    let one = Issuer::login(&mut first);
    let two = Issuer::login(&mut second);
    std::thread::scope(|scope| {
        let a = scope.spawn(|| one.finish(&mut first));
        let b = scope.spawn(|| two.finish(&mut second));
        let (a, b) = (a.join().unwrap(), b.join().unwrap());
        assert_eq!(a["value"]["$variant"], "SignedIn");
        assert_eq!(
            a["value"]["session"]["user_id"],
            b["value"]["session"]["user_id"]
        );
    });
    assert_eq!(
        first
            .db
            .read(|tx| tx.list::<User>("users", ""))
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn policy_changes_and_signout_during_exchange_cancel_pending_flows() {
    let mut ctx = context();
    ctx.mfa_required = true;
    let one = Issuer::login(&mut ctx);
    ctx.mfa_required = false;
    assert_eq!(one.finish(&mut ctx), err("ExpiredChallenge"));
    let two = Issuer::login(&mut ctx);
    let provider = serde_json::from_value(ctx.config["oidc"]["test"].clone()).unwrap();
    // The real sign-out operation can run in the middle of an HTTP request.
    // It must invalidate any pending exchange before the result is committed.
    let mut other = context();
    other.db = ctx.db.clone();
    other.binding = ctx.binding.clone();
    let signer = std::cell::RefCell::new(other);
    let client = |req: HttpRequest| {
        if req.uri().path() == "/token" {
            signer
                .borrow_mut()
                .sessions("sign_out", &json!({}))
                .unwrap();
        }
        two.call(req)
    };
    let result = dispatch(
        &mut ctx,
        "oidc_callback",
        "test",
        &two.callback,
        &provider,
        &client,
    )
    .unwrap();
    assert_eq!(result, err("ExpiredChallenge"));
    assert!(ctx.session.is_none());
    assert!(
        ctx.db
            .read(|tx| tx.list::<User>("users", ""))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn invalid_signature_and_claims_never_create_a_session() {
    let mut ctx = context();
    let mut issuer = Issuer::login(&mut ctx);
    issuer.invalid_signature = true;
    assert_eq!(issuer.finish(&mut ctx), err("InvalidCredentials"));
    for (claim, value) in [
        ("iss", json!("https://other.test")),
        ("aud", json!("other")),
        ("azp", json!("other")),
        ("nonce", json!("other")),
        ("exp", json!(1)),
        ("auth_time", json!(1)),
        ("auth_time", json!(ctx.now / 1000 + 120)),
        ("auth_time", Value::Null),
        ("at_hash", json!("incorrect")),
    ] {
        let mut issuer = Issuer::login(&mut ctx);
        issuer.claims[claim] = value;
        assert_eq!(
            issuer.finish(&mut ctx),
            err("InvalidCredentials"),
            "{claim}"
        );
        assert_eq!(issuer.finish(&mut ctx), err("ExpiredChallenge"));
        assert!(ctx.session.is_none());
    }
}

#[test]
fn mfa_requires_both_configured_evidence_and_fresh_authentication() {
    for (acr, amr, accepted) in [
        ("strong", json!(["otp", "pwd"]), true),
        ("unknown", json!(["otp", "pwd"]), false),
        ("strong", json!(["pwd"]), false),
    ] {
        let mut ctx = context();
        ctx.mfa_required = true;
        let mut issuer = Issuer::login(&mut ctx);
        let verified = ctx.now / 1000 - 90;
        issuer.claims["auth_time"] = json!(verified);
        issuer.claims["acr"] = json!(acr);
        issuer.claims["amr"] = amr;
        let result = issuer.finish(&mut ctx);
        if accepted {
            assert_eq!(result["value"]["$variant"], "SignedIn", "{result}");
            assert_eq!(
                ctx.session.as_ref().unwrap().authenticated_at_ms,
                verified * 1000
            );
            assert_eq!(ctx.session.unwrap().mfa_at_ms, Some(verified * 1000));
        } else {
            assert_eq!(result["value"]["$variant"], "EnrollFactor", "{result}");
            assert!(ctx.session.is_none());
        }
    }
}

#[test]
fn invitation_is_consumed_only_for_first_provisioning() {
    let mut ctx = context();
    ctx.registration = "InviteOnly".into();
    ctx.config["invitations"] = json!([digest("invitation")]);
    assert_eq!(
        Issuer::login(&mut ctx).finish(&mut ctx),
        err("RegistrationClosed")
    );
    let invited = json!({"invitation":"invitation"});
    let issuer = Issuer::begin(&mut ctx, "sign_in_with", invited.clone());
    assert_eq!(issuer.finish(&mut ctx)["value"]["$variant"], "SignedIn");
    let mut other = Issuer::begin(&mut ctx, "sign_in_with", invited);
    other.claims["sub"] = json!("someone-else");
    assert_eq!(other.finish(&mut ctx), err("RegistrationClosed"));
    assert_eq!(
        Issuer::login(&mut ctx).finish(&mut ctx)["value"]["$variant"],
        "SignedIn"
    );
}

#[test]
fn links_only_after_fresh_proof_of_both_identities() {
    let mut ctx = context();
    let email = "alice@example.test";
    let user = User::new(Some(email.into()), Some("local".into()), ctx.now);
    ctx.db
        .write(|tx| {
            tx.put("users", &user.id, &user)?;
            tx.put("emails", email, &user.id)
        })
        .unwrap();
    let mut issuer = Issuer::login(&mut ctx);
    issuer.claims["email"] = json!(email);
    issuer.claims["email_verified"] = json!(true);
    assert_eq!(issuer.finish(&mut ctx), err("Conflict"));
    let provider = json!({"provider":"test"});
    assert_eq!(
        handle(&mut ctx, "link_provider", &provider).unwrap(),
        err("SessionExpired")
    );
    ctx.db
        .clone()
        .write(|tx| ctx.issue_session(tx, &user.id, false, None))
        .unwrap();
    let first = ctx.session.clone().unwrap();
    let mut old = Issuer::begin(&mut ctx, "link_provider", json!({}));
    old.claims["auth_time"] = json!(ctx.now / 1000 - 60);
    assert_eq!(old.finish(&mut ctx), err("InvalidCredentials"));
    let issuer = Issuer::begin(&mut ctx, "link_provider", json!({}));
    let result = issuer.finish(&mut ctx);
    assert_eq!(result["value"]["session"]["user_id"], user.id);
    assert!(!ctx.db.read(|tx| ctx.session_active(tx, &first)).unwrap());
    let mut bad = Issuer::begin(&mut ctx, "reauthenticate", json!({}));
    bad.claims["sub"] = json!("other");
    assert_eq!(bad.finish(&mut ctx), err("InvalidCredentials"));
    let valid = Issuer::begin(&mut ctx, "reauthenticate", json!({}));
    assert_eq!(
        valid.finish(&mut ctx)["value"]["session"]["user_id"],
        user.id
    );
    assert_eq!(
        handle(&mut ctx, "unlink_provider", &provider).unwrap(),
        ok(json!({}))
    );
    assert!(!ctx.db.read(|tx| linked(&ctx, tx, &user.id)).unwrap());
    let mut other = context();
    Issuer::login(&mut other).finish(&mut other);
    assert_eq!(
        handle(&mut other, "unlink_provider", &provider).unwrap(),
        err("Conflict")
    );
}

#[test]
fn disallows_insecure_or_unapproved_endpoints_and_partial_mfa_rules() {
    let mut ctx = context();
    let provider: Provider = serde_json::from_value(ctx.config["oidc"]["test"].clone()).unwrap();
    for url in [
        "http://id.example.test",
        "https://other.test",
        "https://test@id.example.test",
    ] {
        assert!(!provider.permits(&Url::parse(url).unwrap()));
    }
    ctx.config["oidc"]["test"]["requiredAmr"] = json!([]);
    assert!(validate(&ctx.config).is_err());
    ctx.config["oidc"]["test"]["trustedAcr"] = json!([]);
    ctx.config["oidc"]["test"]["issuer"] = json!("http://id.example.test");
    assert!(validate(&ctx.config).is_err());
}
