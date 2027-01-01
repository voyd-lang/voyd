//! Authorization code flow for server-configured OIDC issuers. All network
//! requests run on the auth service's blocking worker, outside database locks.
use crate::{Context, digest, err, field, limited, ok};
use anyhow::{Context as _, Result, ensure};
use openidconnect::{
    AccessTokenHash, AuthenticationContextClass, AuthorizationCode, ClientId, ClientSecret,
    CsrfToken, EndpointMaybeSet, EndpointNotSet, EndpointSet, HttpRequest, HttpResponse, IssuerUrl,
    Nonce, OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope,
    SyncHttpClient, TokenResponse,
    core::{
        CoreAuthPrompt, CoreAuthenticationFlow, CoreClient, CoreJwsSigningAlgorithm,
        CoreProviderMetadata,
    },
    http, reqwest,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, io::Read, time::Duration};
use url::Url;

mod identity;
pub(crate) use identity::linked;
#[cfg(test)]
mod tests;

const MAX_AGE: i64 = 300_000;
const CLOCK_SKEW: i64 = 30_000;
const RESPONSE_LIMIT: usize = 1 << 20;
const FLOWS: &str = "oidc_flows";
type Client = CoreClient<
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Provider {
    issuer: String,
    client_id: String,
    client_secret: String,
    #[serde(default)]
    endpoint_origins: Vec<String>,
    #[serde(default)]
    trusted_acr: Vec<String>,
    #[serde(default)]
    required_amr: Vec<String>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
enum Intent {
    Login,
    Link,
    Reauthenticate,
}

#[derive(Serialize, Deserialize)]
struct Flow {
    intent: Intent,
    provider: String,
    issuer: String,
    client_id: String,
    session_id: Option<String>,
    state_hash: String,
    nonce: String,
    verifier: String,
    invitation_hash: Option<String>,
    started_ms: i64,
    registration: String,
    mfa_required: bool,
}

#[derive(Serialize, Deserialize)]
enum Entry {
    Pending(Box<Flow>),
    Exchanging(String),
}

// No access token or ID token crosses this boundary.
struct Identity {
    subject: String,
    email: Option<String>,
    mfa: bool,
    verified_ms: i64,
}

pub(crate) fn validate(config: &Value) -> Result<()> {
    let Some(providers) = config.get("oidc") else {
        return Ok(());
    };
    let mut issuers = HashSet::new();
    for (name, value) in providers
        .as_object()
        .context("Expected an OIDC provider map")?
    {
        ensure!(
            !name.is_empty()
                && name.len() <= 64
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "Invalid OIDC provider name"
        );
        let provider: Provider = serde_json::from_value(value.clone())?;
        let issuer = https(&provider.issuer)?;
        ensure!(
            issuer.query().is_none() && issuers.insert(issuer),
            "Invalid or duplicate OIDC issuer"
        );
        ensure!(
            !provider.client_id.trim().is_empty() && !provider.client_secret.trim().is_empty(),
            "Missing OIDC client credentials"
        );
        for origin in &provider.endpoint_origins {
            ensure!(
                https(origin)?.origin().ascii_serialization() == *origin,
                "Expected an HTTPS origin"
            );
        }
        ensure!(
            provider.trusted_acr.is_empty() == provider.required_amr.is_empty()
                && provider
                    .trusted_acr
                    .iter()
                    .chain(&provider.required_amr)
                    .all(|v| !v.is_empty() && !v.contains(char::is_whitespace)),
            "Provide both trustedAcr and requiredAmr for OIDC MFA"
        );
    }
    Ok(())
}

fn https(raw: &str) -> Result<Url> {
    let url = Url::parse(raw)?;
    ensure!(
        url.scheme() == "https"
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none(),
        "Invalid OIDC HTTPS URL"
    );
    Ok(url)
}

impl Provider {
    fn permits(&self, url: &Url) -> bool {
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && (Url::parse(&self.issuer).is_ok_and(|issuer| issuer.origin() == url.origin())
                || self
                    .endpoint_origins
                    .contains(&url.origin().ascii_serialization()))
    }

    fn discover(&self, http: &impl SyncHttpClient, callback: String) -> Result<Client> {
        let metadata = CoreProviderMetadata::discover(&IssuerUrl::new(self.issuer.clone())?, http)
            .map_err(|_| anyhow::anyhow!("OIDC discovery failed"))?;
        ensure!(
            self.permits(metadata.authorization_endpoint().url())
                && metadata
                    .token_endpoint()
                    .is_some_and(|url| self.permits(url.url())),
            "Unapproved OIDC endpoint"
        );
        let client = CoreClient::from_provider_metadata(
            metadata,
            ClientId::new(self.client_id.clone()),
            Some(ClientSecret::new(self.client_secret.clone())),
        );
        Ok(client.set_redirect_uri(RedirectUrl::new(callback)?))
    }

    // Controls every HTTP hop, including the JWKS lookup within discovery.
    fn request(
        &self,
        client: &reqwest::blocking::Client,
        req: HttpRequest,
    ) -> Result<HttpResponse> {
        let request: reqwest::blocking::Request = req.try_into()?;
        ensure!(self.permits(request.url()), "Unapproved OIDC endpoint");
        let mut response = client.execute(request)?;
        let mut builder = http::Response::builder().status(response.status());
        *builder.headers_mut().unwrap() = response.headers().clone();
        let mut body = Vec::new();
        (&mut response)
            .take((RESPONSE_LIMIT + 1) as u64)
            .read_to_end(&mut body)?;
        ensure!(body.len() <= RESPONSE_LIMIT, "Oversize OIDC response");
        Ok(builder.body(body)?)
    }
}

pub(crate) fn handle(ctx: &mut Context, action: &str, body: &Value) -> Result<Value> {
    let name = field(body, "provider")?;
    let Some(config) = ctx.config["oidc"].get(name) else {
        return Ok(err("Unsupported"));
    };
    let provider: Provider = serde_json::from_value(config.clone())?;
    if action == "unlink_provider" {
        return identity::unlink(ctx, name, &provider);
    }
    let http = reqwest::blocking::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    dispatch(ctx, action, name, body, &provider, &|req| {
        provider
            .request(&http, req)
            .map_err(|_| std::io::Error::other("OIDC request failed"))
    })
}

fn dispatch(
    ctx: &mut Context,
    action: &str,
    name: &str,
    body: &Value,
    provider: &Provider,
    http: &impl SyncHttpClient,
) -> Result<Value> {
    let prefix = ctx.config["prefix"].as_str().unwrap_or("/auth");
    let path = format!("{prefix}/oidc/{name}/callback");
    let callback = format!("{}{path}", field(&ctx.config, "origin")?);
    if action == "oidc_callback" {
        if ctx.path != path {
            return Ok(err("Forbidden"));
        }
        let Some(flow) = take_flow(ctx, name, provider, body)? else {
            return Ok(err("ExpiredChallenge"));
        };
        let result = if !body["error"].is_null() {
            Err(err("Cancelled"))
        } else {
            exchange(&flow, provider, http, callback, body)
        };
        // A slow exchange must not extend the original proof or the flow.
        ctx.now = crate::now_ms();
        let mut notify_email = None;
        let outcome = ctx.db.clone().write(|tx| {
            // A concurrent sign-out or newer authorization can cancel an
            // exchange while the token endpoint is responding.
            if !matches!(tx.get::<Entry>(FLOWS,&ctx.binding)?,
                Some(Entry::Exchanging(hash)) if hash == flow.state_hash)
            {
                return Ok(err("ExpiredChallenge"));
            }
            tx.delete(FLOWS, &ctx.binding)?;
            let outcome = match result {
                Ok(_) if flow.started_ms + MAX_AGE <= ctx.now => err("ExpiredChallenge"),
                Ok(identity) => identity::finish(ctx, tx, &flow, identity, &mut notify_email)?,
                Err(outcome) => outcome,
            };
            ctx.set_resume(tx, &outcome)?;
            Ok(outcome)
        })?;
        if let Some(email) = notify_email {
            let _ = crate::local::notify(ctx, &email, "provider_linked");
        }
        ctx.redirect = Some("/".to_owned());
        return Ok(outcome);
    }

    let intent = match action {
        "sign_in_with" => Intent::Login,
        "link_provider" => Intent::Link,
        "reauthenticate" => Intent::Reauthenticate,
        _ => return Ok(err("Unsupported")),
    };
    if !ctx.rate_limit("oidc.start", &ctx.binding, 10, 60_000)? {
        return Ok(limited(60));
    }
    if intent != Intent::Login {
        let Some(session) = ctx.session.clone() else {
            return Ok(err("SessionExpired"));
        };
        if intent == Intent::Link {
            let denied = ctx.db.clone().write(|tx| {
                identity::require_proof(ctx, tx, &session, &format!("auth.link_provider:{name}"))
            })?;
            if let Some(denied) = denied {
                return Ok(denied);
            }
        }
    }

    let client = provider.discover(http, callback)?;
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let mut request = client
        .authorize_url(
            CoreAuthenticationFlow::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .set_pkce_challenge(challenge)
        .add_scope(Scope::new("email".into()));
    request = if intent == Intent::Login {
        request.set_max_age(Duration::from_millis(MAX_AGE as u64))
    } else {
        request
            .add_prompt(CoreAuthPrompt::Login)
            .set_max_age(Duration::ZERO)
    };
    for acr in &provider.trusted_acr {
        request = request.add_auth_context_value(AuthenticationContextClass::new(acr.clone()));
    }
    let (url, state, nonce) = request.url();
    let invitation_hash = body["invitation"].as_str().map(digest);
    let flow = Flow {
        intent,
        provider: name.to_owned(),
        issuer: provider.issuer.clone(),
        client_id: provider.client_id.clone(),
        session_id: ctx.session.as_ref().map(|s| s.id.clone()),
        state_hash: digest(state.secret()),
        nonce: nonce.secret().to_owned(),
        verifier: verifier.secret().to_owned(),
        invitation_hash,
        started_ms: ctx.now,
        registration: ctx.registration.clone(),
        mfa_required: ctx.mfa_required,
    };
    ctx.db.write(|tx| {
        tx.delete("resume", &ctx.binding)?;
        tx.put_expiring(
            FLOWS,
            &ctx.binding,
            &Entry::Pending(Box::new(flow)),
            ctx.now + MAX_AGE,
        )
    })?;
    Ok(ok(
        json!({"$variant":"Redirecting","location":url.to_string()}),
    ))
}

// One pending flow per initiating browser. Consume state before any network
// I/O so a concurrent callback cannot exchange the same code twice.
fn take_flow(ctx: &Context, name: &str, provider: &Provider, body: &Value) -> Result<Option<Flow>> {
    let Some(state) = body["state"].as_str() else {
        return Ok(None);
    };
    ctx.db.write(|tx| {
        let Some(Entry::Pending(flow)) = tx.get::<Entry>(FLOWS, &ctx.binding)? else {
            return Ok(None);
        };
        if flow.state_hash != digest(state)
            || flow.provider != name
            || flow.issuer != provider.issuer
            || flow.client_id != provider.client_id
            || (!body["iss"].is_null() && body["iss"] != provider.issuer)
        {
            return Ok(None);
        }
        if flow.started_ms + MAX_AGE <= ctx.now
            || flow.registration != ctx.registration
            || flow.mfa_required != ctx.mfa_required
            || flow.session_id.as_deref() != ctx.session.as_ref().map(|s| s.id.as_str())
        {
            tx.delete(FLOWS, &ctx.binding)?;
            return Ok(None);
        }
        tx.put_expiring(
            FLOWS,
            &ctx.binding,
            &Entry::Exchanging(flow.state_hash.clone()),
            flow.started_ms + MAX_AGE,
        )?;
        Ok(Some(*flow))
    })
}

fn exchange(
    flow: &Flow,
    provider: &Provider,
    http: &impl SyncHttpClient,
    callback: String,
    body: &Value,
) -> Result<Identity, Value> {
    let code = body["code"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 8192)
        .ok_or_else(|| err("InvalidCode"))?;
    let client = provider
        .discover(http, callback)
        .map_err(|_| err("Unavailable"))?;
    let response = client
        .exchange_code(AuthorizationCode::new(code.to_owned()))
        .map_err(|_| err("Unavailable"))?
        .set_pkce_verifier(PkceCodeVerifier::new(flow.verifier.clone()))
        .request(http)
        .map_err(|error| match error {
            openidconnect::RequestTokenError::Request(_) => err("Unavailable"),
            _ => err("InvalidCode"),
        })?;
    let id_token = response
        .id_token()
        .ok_or_else(|| err("InvalidCredentials"))?;
    let verifier = client.id_token_verifier();
    let invalid = || err("InvalidCredentials");
    // Accept only asymmetric algorithms advertised by this issuer.
    let alg = id_token.signing_alg().map_err(|_| invalid())?;
    if matches!(
        alg,
        CoreJwsSigningAlgorithm::HmacSha256
            | CoreJwsSigningAlgorithm::HmacSha384
            | CoreJwsSigningAlgorithm::HmacSha512
            | CoreJwsSigningAlgorithm::None
    ) {
        return Err(invalid());
    }
    let claims = id_token
        .claims(&verifier, &Nonce::new(flow.nonce.clone()))
        .map_err(|_| invalid())?;
    if let Some(expected) = claims.access_token_hash() {
        let key = id_token.signing_key(&verifier).map_err(|_| invalid())?;
        let actual = AccessTokenHash::from_token(response.access_token(), alg, key)
            .map_err(|_| invalid())?;
        if *expected != actual {
            return Err(invalid());
        }
    }
    let auth_time = claims.auth_time().ok_or_else(invalid)?.timestamp_millis();
    let issued = claims.issue_time().timestamp_millis();
    let now = crate::now_ms();
    let earliest = if flow.intent == Intent::Login {
        now - MAX_AGE
    } else {
        flow.started_ms
    };
    let subject = claims.subject().as_str();
    if subject.is_empty()
        || subject.len() > 255
        || !subject.is_ascii()
        || subject.chars().any(char::is_control)
        || issued < flow.started_ms - CLOCK_SKEW
        || issued > now + CLOCK_SKEW
        || auth_time < earliest - CLOCK_SKEW
        || auth_time > now + CLOCK_SKEW
        || auth_time > issued + CLOCK_SKEW
        || claims
            .authorized_party()
            .is_some_and(|party| party.as_str() != provider.client_id)
        || claims.audiences().len() != 1
    {
        return Err(invalid());
    }
    let mfa = now.abs_diff(auth_time) <= MAX_AGE as u64
        && claims.auth_context_ref().is_some_and(|acr| {
            provider
                .trusted_acr
                .iter()
                .any(|trusted| trusted == acr.as_str())
        })
        && claims.auth_method_refs().is_some_and(|amr| {
            !provider.required_amr.is_empty()
                && provider
                    .required_amr
                    .iter()
                    .all(|required| amr.iter().any(|claim| claim.as_str() == required))
        });
    let email = claims
        .email()
        .filter(|_| claims.email_verified() == Some(true))
        .and_then(|email| crate::local::normalize_email(email.as_str()));
    Ok(Identity {
        subject: subject.to_owned(),
        email,
        mfa,
        verified_ms: auth_time.min(now),
    })
}
