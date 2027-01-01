use super::*;
use crate::credentials::{Cookies, Scope};
use http_body_util::{BodyExt, Full};
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use reqwest::header::{HeaderMap, SET_COOKIE};
use std::{convert::Infallible, sync::Mutex as SyncMutex};
use tokio::net::TcpListener;
use tokio_rustls::{
    TlsAcceptor,
    rustls::{self, ServerConfig, pki_types::PrivatePkcs8KeyDer},
};

#[derive(Default, Clone)]
struct Vault(Arc<SyncMutex<Option<String>>>);
impl CredentialStore for Vault {
    fn load(&self, _: &str) -> Result<Option<String>> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn store(&self, _: &str, secret: Option<&str>) -> Result<()> {
        *self.0.lock().unwrap() = secret.map(String::from);
        Ok(())
    }
}

#[tokio::test]
async fn grants_confine_auth_to_one_profile_and_origin() -> Result<()> {
    let open = |base: &str, profile: &str| {
        AuthClient::open(base, profile, Vault::default(), NoInteraction)
    };
    for url in [
        "http://example.org/auth",
        "https://me@example.org/auth",
        "https://example.org/auth?x=1",
        "https://example.org/auth#x",
    ] {
        assert!(open(url, "app").is_err());
    }
    let client = open("https://example.org/auth", "app")?;
    assert_eq!(
        client.profile_key,
        open("https://example.org/auth/", "app")?.profile_key
    );
    assert_ne!(
        client.profile_key,
        open("https://example.org/auth", "other")?.profile_key
    );
    assert_ne!(
        client.profile_key,
        open("https://example.org:444/auth", "app")?.profile_key
    );
    let mut grants = Grants::default();
    grants.request_scope = true;
    assert!(client.install(&mut grants).is_err());
    grants.request_scope = false;
    client.install(&mut grants)?;
    assert!(grants.has("voyd.auth.client.invoke"));
    assert!(client.install(&mut grants).is_err());
    for name in [
        "../admin",
        "user_id",
        "passkey_start",
        "oidc_callback",
        "https://evil.example/",
    ] {
        assert_eq!(client.invoke(name, "{}").await?, error("Unsupported"));
    }
    for path in [
        "/auth",
        "/auth/current",
        "//evil.example",
        "/../evil",
        "/%2fadmin",
        "/api?to=x",
        "/ok#x",
        "https://example.org/api",
    ] {
        assert!(client.endpoint(Method::GET, path).is_err());
    }
    assert!(client.endpoint(Method::CONNECT, "/data").is_err());
    let callback = client.base.join("oidc/test/callback")?;
    for url in [
        "https://evil.example/auth/oidc/test/callback?code=x",
        "https://example.org/auth/current?code=x",
        "https://example.org/auth/oidc/test/callback?code=x#token",
    ] {
        assert!(client.callback(&callback, Url::parse(url)?).await.is_err());
    }
    Ok(())
}

const SESSION: &str = "__Host-voyd-session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const FLOW: &str = "__Host-voyd-flow=BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";
const STEP_UP: &str = "__Host-voyd-flow=CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";
const ATTRS: &str = "Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=60";

#[test]
fn cookies_require_secure_scope_valid_tokens_and_a_live_expiration() -> Result<()> {
    let mut headers = HeaderMap::new();
    let mut cookies = Cookies::default();
    for invalid in [
        format!("{SESSION}; {ATTRS}; Domain=example.org"),
        format!("{SESSION}; Path=/; Secure; Max-Age=60"),
        format!("{SESSION}; {ATTRS}; Max-Age=99"),
        format!("__Host-voyd-session=invalid; {ATTRS}"),
    ] {
        headers.insert(SET_COOKIE, invalid.parse()?);
        assert!(cookies.apply(&headers, 1).is_err());
    }
    headers.insert(SET_COOKIE, format!("{SESSION}; {ATTRS}").parse()?);
    headers.append(SET_COOKIE, format!("{FLOW}; {ATTRS}").parse()?);
    headers.append(SET_COOKIE, "unrelated=ignore".parse()?);
    assert!(cookies.apply(&headers, 1)?);
    let header = cookies.header(Scope::Auth)?.unwrap();
    assert!(header.is_sensitive());
    assert_eq!(header, format!("{SESSION}; {FLOW}"));
    assert_eq!(cookies.header(Scope::Application)?.unwrap(), SESSION);
    let stored = cookies.encoded()?.unwrap().to_string();
    assert!(
        Cookies::read(Some(stored), 61)?
            .header(Scope::Auth)?
            .is_none()
    );
    headers.insert(
        SET_COOKIE,
        "__Host-voyd-session=; Path=/; Secure; HttpOnly; Max-Age=0".parse()?,
    );
    assert!(cookies.apply(&headers, 10)?);
    assert_eq!(cookies.header(Scope::Auth)?.unwrap(), FLOW);
    Ok(())
}

struct Platform;
impl UserAgent for Platform {
    fn authorize(&self, url: Url, mut callback: Url) -> Interaction<'_, Url> {
        assert_eq!(url.as_str(), "https://issuer.example/authorize?state=bound");
        assert_eq!(callback.path(), "/auth/oidc/test/callback");
        callback.set_query(Some("state=bound&code=grant"));
        Box::pin(async { Ok(callback) })
    }

    fn passkey(&self, kind: Passkey, origin: String, options: Value) -> Interaction<'_, Value> {
        assert!(matches!(kind, Passkey::Authenticate));
        assert!(origin.starts_with("https://127.0.0.1:"));
        assert_eq!(options["challenge"], "nonce");
        Box::pin(async { Ok(json!({"id":"platform"})) })
    }
}

// Exercise the actual TLS transport without OS credential prompts or external services.
async fn handle(req: Request<Incoming>) -> Result<Response<Full<Bytes>>, Infallible> {
    let (parts, body) = req.into_parts();
    let payload = if parts.method == Method::POST {
        assert_eq!(parts.headers["X-Voyd-CSRF"], "1");
        assert_eq!(
            parts.headers["origin"],
            format!("https://{}", parts.headers["host"].to_str().unwrap())
        );
        let body: Value =
            serde_json::from_slice(&body.collect().await.unwrap().to_bytes()).unwrap();
        body["payload"]
            .as_str()
            .map(|s| serde_json::from_str(s).unwrap())
            .unwrap_or(body)
    } else {
        assert_eq!(parts.method, Method::GET);
        Value::Null
    };
    let cookie = parts.headers.get("cookie").map(|v| v.to_str().unwrap());
    let signed_in =
        json!({"$variant":"SignedIn","session":{"user_id":"test","expires_at_ms":"9999999999999"}});
    let mut response = Response::builder().header("Content-Type", "application/json");
    let value = match parts.uri.path() {
        "/auth/sign_in" => {
            assert_eq!(cookie, None);
            assert_eq!(payload["identifier"], "user");
            response = response.header(SET_COOKIE, format!("{FLOW}; {ATTRS}"));
            json!({"$variant":"VerifyFactor","challenge":{"id":"challenge","methods":[{"$variant":"Totp"}],"expires_at_ms":"9999999999999"}})
        }
        "/auth/verify_totp" => {
            if payload["challenge_id"] == "delete" {
                assert_eq!(cookie.unwrap(), format!("{SESSION}; {STEP_UP}"));
                response = response.header(SET_COOKIE, format!("{FLOW}; {ATTRS}"));
            } else {
                assert_eq!(cookie, Some(FLOW));
                assert_eq!(payload, json!({"code":"123456","challenge_id":"challenge"}));
            }
            response = response.header(SET_COOKIE, format!("{SESSION}; {ATTRS}"));
            signed_in
        }
        "/api/delete" => {
            assert_eq!(cookie, Some(SESSION));
            let error = json!({"$variant":"StepUpRequired","challenge":{"id":"delete","methods":[{"$variant":"Totp"}],"expires_at_ms":"9999999999999"}});
            return Ok(response
                .status(403)
                .header(SET_COOKIE, format!("{STEP_UP}; {ATTRS}"))
                .header(
                    SET_COOKIE,
                    "__Host-voyd-session=; Path=/; Secure; HttpOnly; Max-Age=0",
                )
                .body(Full::from(error.to_string()))
                .unwrap());
        }
        "/api/notes" => {
            assert_eq!(cookie, Some(SESSION));
            assert_eq!(parts.uri.query(), Some("q=terms%26x%3Dy"));
            assert_eq!(payload["note"], "hello");
            return Ok(response
                .header(
                    SET_COOKIE,
                    "__Host-voyd-session=; Path=/; Secure; HttpOnly; Max-Age=0",
                )
                .body(Full::from(r#"{"saved":true}"#))
                .unwrap());
        }
        "/api/redirect" | "/auth/current" => {
            return Ok(response
                .status(307)
                .header("Location", "/unexpected")
                .body(Full::default())
                .unwrap());
        }
        "/auth/sign_out" => {
            assert_eq!(cookie.unwrap(), format!("{SESSION}; {FLOW}"));
            json!({})
        }
        "/auth/sign_in_with" => {
            assert_eq!(cookie, None);
            assert_eq!(payload["provider"], "test");
            response = response.header(SET_COOKIE, format!("{FLOW}; {ATTRS}"));
            json!({"$variant":"Redirecting","location":"https://issuer.example/authorize?state=bound"})
        }
        "/auth/oidc/test/callback" => {
            assert_eq!(cookie, Some(FLOW));
            assert_eq!(parts.uri.query(), Some("state=bound&code=grant"));
            return Ok(response
                .status(303)
                .header("Location", "/")
                .body(Full::default())
                .unwrap());
        }
        "/auth/resume" => {
            assert_eq!(cookie, Some(FLOW));
            json!({"$variant":"Some","value":{"$variant":"VerifyFactor","challenge":{"id":"mfa","methods":[{"$variant":"Passkey"}],"expires_at_ms":"9999999999999"}}})
        }
        "/auth/passkey_start" => {
            assert_eq!(cookie, Some(FLOW));
            assert_eq!(
                payload,
                json!({"purpose":"verify_passkey","challenge_id":"mfa"})
            );
            json!({"ceremony_id":"bound","publicKey":{"challenge":"nonce"}})
        }
        "/auth/verify_passkey" => {
            assert_eq!(cookie, Some(FLOW));
            assert_eq!(
                payload,
                json!({"ceremony_id":"bound","credential":{"id":"platform"}})
            );
            response = response.header(SET_COOKIE, format!("{SESSION}; {ATTRS}"));
            signed_in
        }
        other => panic!("Unexpected path {other}"),
    };
    let result = json!({"$variant":"Ok","value":value});
    let envelope = json!({"result":result.to_string()});
    Ok(response.body(Full::from(envelope.to_string())).unwrap())
}

#[tokio::test]
async fn sends_credentials_only_on_the_authorized_tls_requests() -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("https://{}/auth", listener.local_addr()?);
    let pair = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned()])?;
    let key = PrivatePkcs8KeyDer::from(pair.signing_key.serialize_der());
    // Keep this loopback-only fixture on the same TLS provider as reqwest.
    #[expect(deprecated, reason = "rustls 0.23 deprecates its only ring provider")]
    let provider = rustls::crypto::ring::default_provider();
    let config = ServerConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![pair.cert.der().clone()], key.into())?;
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let server = tokio::spawn(async move {
        for _ in 0..13 {
            let (stream, _) = listener.accept().await.unwrap();
            let tls = acceptor.accept(stream).await.unwrap();
            http1::Builder::new()
                .keep_alive(false)
                .serve_connection(TokioIo::new(tls), service_fn(handle))
                .await
                .unwrap();
        }
    });
    let vault = Vault::default();
    let mut client = AuthClient::open(&base, "app", vault.clone(), Platform)?;
    client.http = transport()
        .add_root_certificate(reqwest::Certificate::from_der(pair.cert.der())?)
        .build()?;
    let sign_in = client
        .invoke("sign_in", r#"{"identifier":"user","password":"example"}"#)
        .await?;
    assert_eq!(sign_in["value"]["$variant"], "VerifyFactor");
    let verified = client
        .invoke(
            "verify_totp",
            r#"{"code":"123456","challenge_id":"challenge"}"#,
        )
        .await?;
    assert_eq!(verified["value"]["$variant"], "SignedIn");
    assert!(!verified.to_string().contains("AAAAA"));
    let notes = client.endpoint(Method::POST, "/api/notes")?;
    let saved = notes
        .request(&[("q", "terms&x=y")], Some(&json!({"note":"hello"})))
        .await?;
    assert_eq!(saved.body, Some(json!({"saved":true})));
    let challenge = client
        .endpoint(Method::POST, "/api/delete")?
        .request(&[], Some(&json!({})))
        .await?;
    assert_eq!(challenge.status, 403);
    assert_eq!(challenge.body.unwrap()["challenge"]["id"], "delete");
    let step_up = client
        .invoke(
            "verify_totp",
            r#"{"code":"234567","challenge_id":"delete"}"#,
        )
        .await?;
    assert_eq!(step_up["value"]["$variant"], "SignedIn");
    assert!(
        client
            .endpoint(Method::GET, "/api/redirect")?
            .request(&[], None)
            .await
            .is_err()
    );
    assert_eq!(client.invoke("current", "{}").await?, error("Unavailable"));
    assert_eq!(client.invoke("sign_out", "{}").await?["$variant"], "Ok");
    assert!(vault.load("")?.is_none());

    let resumed = client
        .invoke("sign_in_with", r#"{"provider":"test"}"#)
        .await?;
    assert_eq!(resumed["value"]["challenge"]["id"], "mfa");
    let passkey = client
        .invoke("verify_passkey", r#"{"challenge_id":"mfa"}"#)
        .await?;
    assert_eq!(passkey["value"]["$variant"], "SignedIn");
    assert!(vault.load("")?.is_some());
    tokio::time::timeout(Duration::from_secs(3), server).await??;
    Ok(())
}
