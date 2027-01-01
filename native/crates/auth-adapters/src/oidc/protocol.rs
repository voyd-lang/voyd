//! Pinned authorization code profile. No discovery, redirects, ambient
//! proxy, dynamic issuer or user-supplied endpoint.
use super::{Pending, Provider, Registered, now};
use crate::{Error, Outcome, crypto};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use openidconnect::{
    AccessTokenHash, AuthType, AuthUrl, AuthorizationCode, ClientId, ClientSecret, CsrfToken,
    HttpRequest, HttpResponse, IssuerUrl, Nonce, OAuth2TokenResponse, PkceCodeChallenge,
    PkceCodeVerifier, RedirectUrl, TokenResponse, TokenUrl,
    core::{CoreAuthenticationFlow, CoreClient, CoreJsonWebKeySet, CoreJwsSigningAlgorithm},
    http, reqwest,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io, time::Duration};

pub(super) fn transport(ca: Option<&str>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .no_proxy()
        .timeout(Duration::from_secs(10));
    if let Some(pem) = ca {
        ensure!(pem.len() <= 16384, "Invalid trust root");
        builder = builder
            .tls_built_in_root_certs(false)
            .add_root_certificate(reqwest::Certificate::from_pem(pem.as_bytes())?);
    }
    Ok(builder.build()?)
}

fn client(provider: &Provider, keys: CoreJsonWebKeySet) -> Result<CoreClient> {
    Ok(CoreClient::new(
        ClientId::new(provider.client_id.clone()),
        IssuerUrl::new(provider.issuer.clone())?,
        keys,
    )
    .set_redirect_uri(RedirectUrl::new(provider.redirect_uri.clone())?))
}

pub(super) fn authorize(provider: &Provider, flow: &Pending) -> Result<String> {
    let verifier = PkceCodeVerifier::new(flow.verifier.clone());
    let state = flow.state.clone();
    let nonce = flow.nonce.clone();
    let (url, _, _) = client(provider, CoreJsonWebKeySet::new(vec![]))?
        .set_auth_uri(AuthUrl::new(provider.authorization_url.clone())?)
        .authorize_url(
            CoreAuthenticationFlow::AuthorizationCode,
            move || CsrfToken::new(state),
            move || Nonce::new(nonce),
        )
        .set_pkce_challenge(PkceCodeChallenge::from_code_verifier_sha256(&verifier))
        .set_max_age(Duration::from_secs(300))
        .url();
    Ok(url.into())
}

async fn limited(request: reqwest::RequestBuilder, token: bool) -> io::Result<HttpResponse> {
    let mut reply = request
        .send()
        .await
        .map_err(|_| io::Error::other("Transport error"))?;
    if reply.status() != http::StatusCode::OK
        && !(token && reply.status() == http::StatusCode::BAD_REQUEST)
    {
        return Err(io::Error::other("Rejected OIDC request"));
    }
    let mut bytes = vec![];
    while let Some(chunk) = reply
        .chunk()
        .await
        .map_err(|_| io::Error::other("Response error"))?
    {
        if bytes.len() + chunk.len() > 1048576 {
            return Err(io::Error::other("Oversized OIDC response"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut response = HttpResponse::new(bytes);
    *response.status_mut() = reply.status();
    *response.headers_mut() = std::mem::take(reply.headers_mut());
    Ok(response)
}

// openidconnect verifies the JWS, issuer and audience but does not
// enforce key_ops or the RS256 minimum key size. Apply the same eligibility
// checks as the Node verifier before it selects a key by kid. Ignore other
// keys in a rotating issuer set (RFC 7517 §4.3, RFC 7518 §3.3).
fn verification_keys(body: &[u8]) -> Outcome<CoreJsonWebKeySet> {
    let mut jwks: Value = serde_json::from_slice(body).map_err(|_| Error::Rejected)?;
    let keys = jwks
        .get_mut("keys")
        .and_then(Value::as_array_mut)
        .ok_or(Error::Rejected)?;
    keys.retain(|key| {
        if key["kty"] != "RSA"
            || key.get("use").is_some_and(|v| v != "sig")
            || key.get("alg").is_some_and(|v| v != "RS256")
            || key.get("key_ops").is_some_and(|v| {
                !v.as_array()
                    .is_some_and(|ops| ops.iter().any(|op| op == "verify"))
            })
        {
            return false;
        }
        // The JWK modulus is a minimal, unsigned, big-endian integer.
        // A 256-byte modulus is 2048 bits only if its high bit is set.
        key["n"]
            .as_str()
            .and_then(|n| URL_SAFE_NO_PAD.decode(n).ok())
            .is_some_and(|n| match n.as_slice() {
                [first, ..] if *first != 0 => n.len() > 256 || n.len() == 256 && *first >= 0x80,
                _ => false,
            })
    });
    serde_json::from_value(jwks).map_err(|_| Error::Rejected)
}

pub(super) async fn redeem(
    registered: &Registered,
    flow: &Pending,
    code: String,
) -> Outcome<Value> {
    let provider = &registered.provider;
    let token = TokenUrl::new(provider.token_url.clone()).map_err(|_| Error::Unavailable)?;
    let exchange = client(provider, CoreJsonWebKeySet::new(vec![]))
        .map_err(|_| Error::Unavailable)?
        .set_token_uri(token)
        .set_client_secret(ClientSecret::new(provider.client_secret.clone()))
        .set_auth_type(AuthType::BasicAuth);
    let post = |request: HttpRequest| async move {
        let (parts, body) = request.into_parts();
        if parts.method != http::Method::POST || parts.uri.to_string() != provider.token_url {
            return Err(io::Error::other("Unexpected endpoint"));
        }
        limited(
            registered
                .http
                .post(&provider.token_url)
                .headers(parts.headers)
                .body(body),
            true,
        )
        .await
    };
    let response = exchange
        .exchange_code(AuthorizationCode::new(code))
        .set_pkce_verifier(PkceCodeVerifier::new(flow.verifier.clone()))
        .request_async(&post)
        .await
        .map_err(|err| match err {
            openidconnect::RequestTokenError::Request(_) => Error::Unavailable,
            _ => Error::Rejected,
        })?;
    let token = response.id_token().ok_or(Error::Rejected)?;
    let alg = token.signing_alg().map_err(|_| Error::Rejected)?;
    if *alg != CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256 {
        return Err(Error::Rejected);
    }
    let jwks = limited(registered.http.get(&provider.jwks_url), false)
        .await
        .map_err(|_| Error::Unavailable)?;
    let keys = verification_keys(jwks.body())?;
    let client = client(provider, keys).map_err(|_| Error::Unavailable)?;
    let verifier = client
        .id_token_verifier()
        .set_allowed_algs([CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256]);
    let claims = token
        .claims(&verifier, &Nonce::new(flow.nonce.clone()))
        .map_err(|_| Error::Rejected)?;
    if let Some(expected) = claims.access_token_hash() {
        let key = token.signing_key(&verifier).map_err(|_| Error::Rejected)?;
        let actual = AccessTokenHash::from_token(response.access_token(), alg, key)
            .map_err(|_| Error::Rejected)?;
        if *expected != actual {
            return Err(Error::Rejected);
        }
    }
    // openidconnect does not expose nbf. Check this and the precise numeric
    // date profile on the already verified JWT, never on unverified data.
    let raw = token.to_string();
    let encoded = raw.split('.').nth(1).ok_or(Error::Rejected)?;
    let payload: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(encoded)
            .map_err(|_| Error::Rejected)?,
    )
    .map_err(|_| Error::Rejected)?;
    let second = |key: &str| {
        payload[key]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or(Error::Rejected)
    };
    let now = now()? / 1000;
    let issued = second("iat")?;
    let expires = second("exp")?;
    let authenticated = second("auth_time")?;
    let subject = claims.subject().as_str();
    let text = |value: &Value| value.as_str().is_some_and(|s| crypto::valid(s, 256));
    if now * 1000 >= flow.started + 300_000
        || issued < flow.started / 1000 - 30
        || issued > now + 30
        || expires <= now
        || expires <= issued
        || payload.get("nbf").is_some() && second("nbf")? > now + 30
        || authenticated < now - 300
        || authenticated > issued + 30
        || authenticated > now + 30
        || payload["iss"] != provider.issuer
        || payload.get("azp").is_some_and(|v| v != &provider.client_id)
        || claims.audiences().len() != 1
        || claims.audiences()[0].as_str() != provider.client_id
        || !(1..=255).contains(&subject.len())
        || !subject.bytes().all(|b| b.is_ascii_graphic())
        || payload.get("acr").is_some_and(|v| !text(v))
        || payload.get("amr").is_some_and(|v| {
            !v.as_array()
                .is_some_and(|methods| methods.len() <= 64 && methods.iter().all(text))
        })
        || payload.get("at_hash").is_some_and(|v| !v.is_string())
    {
        return Err(Error::Rejected);
    }
    let key = Sha256::new()
        .chain_update(b"voyd.auth.identity.v2\0")
        .chain_update(&provider.issuer)
        .chain_update(b"\0")
        .chain_update(subject)
        .finalize();
    let mut result = json!({
        "issuer":provider.issuer, "subject":subject, "lookup_key":URL_SAFE_NO_PAD.encode(key),
        "auth_time_ms":(authenticated * 1000).to_string(),
        "amr":payload.get("amr").cloned().unwrap_or_else(|| json!([])),
    });
    if let Some(acr) = payload.get("acr") {
        result["acr"] = acr.clone();
    }
    Ok(result)
}
