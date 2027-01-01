//! Typed request-local OIDC bindings. Storage, consumption and admission
//! are controlled by the Voyd caller. Only a successful protocol exchange
//! can authorize delivery of a credential on this GET.
mod protocol;

use crate::{Error, Outcome, arguments, bind, crypto, present, reply};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio_util::sync::CancellationToken;
use url::Url;
use voyd_web::{Navigation, RequestGrants};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Provider {
    name: String,
    issuer: String,
    client_id: String,
    client_secret: String,
    authorization_url: String,
    token_url: String,
    jwks_url: String,
    redirect_uri: String,
    #[serde(default, deserialize_with = "present")]
    ca_pem: Option<String>,
}

struct Registered {
    cookie: String,
    origin: String,
    path: String,
    binding: String,
    provider: Provider,
    http: openidconnect::reqwest::Client,
}

pub(super) struct Providers {
    key: Zeroizing<[u8; 32]>,
    configured: HashMap<String, Registered>,
}

impl Providers {
    pub(super) fn new(key: Zeroizing<[u8; 32]>, values: Vec<Provider>) -> Result<Self> {
        let mut configured = HashMap::new();
        let mut redirects = HashSet::new();
        ensure!(!values.is_empty(), "Expected OIDC providers");
        for provider in values {
            ensure!(
                redirects.insert(provider.redirect_uri.clone())
                    && !configured.contains_key(&provider.name),
                "Expected unique OIDC names and callbacks"
            );
            configured.insert(provider.name.clone(), Registered::new(provider)?);
        }
        Ok(Self { key, configured })
    }

    pub(super) fn request_grants(self, operations: Vec<String>) -> RequestGrants {
        let providers = Rc::new(self);
        Box::new(move |info, grants| {
            let request = Rc::new(Request {
                providers: providers.clone(),
                path: info.path.to_owned(),
                navigation: info.navigation,
                signal: info.signal,
            });
            for id in &operations {
                let ctx = request.clone();
                match id.as_str() {
                    "voyd.auth.oidc.prepare" => bind(grants, id, move |args| ctx.prepare(args))?,
                    "voyd.auth.oidc.navigate" => bind(grants, id, move |args| ctx.navigate(args))?,
                    "voyd.auth.oidc.check" => {
                        bind(grants, id, move |(name, response): (String, Callback)| {
                            ctx.check(&name, &response).map(|_| json!({}))
                        })?
                    }
                    "voyd.auth.oidc.cancel" => bind(grants, id, move |args| ctx.cancel(args))?,
                    "voyd.auth.oidc.redeem" => grants.grant(id, move |values| {
                        let ctx = ctx.clone();
                        async move { Ok(reply(ctx.redeem(arguments(values)?).await)) }
                    })?,
                    _ => bail!("Unexpected navigation operation"),
                }
            }
            Ok(())
        })
    }
}

impl Registered {
    fn new(provider: Provider) -> Result<Self> {
        let endpoint = |raw: &str, redirect: bool, issuer: bool| -> Result<Url> {
            let url = Url::parse(raw)?;
            ensure!(
                crypto::valid(raw, 2048)
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
                    && (url.as_str() == raw || issuer && url.origin().ascii_serialization() == raw)
                    && (url.scheme() == "https"
                        || redirect
                            && url.scheme() == "http"
                            && url.host_str() == Some("localhost")),
                "Invalid OIDC endpoint"
            );
            Ok(url)
        };
        endpoint(&provider.issuer, false, true)?;
        endpoint(&provider.authorization_url, false, false)?;
        endpoint(&provider.token_url, false, false)?;
        endpoint(&provider.jwks_url, false, false)?;
        let redirect = endpoint(&provider.redirect_uri, true, false)?;
        ensure!(
            (1..=64).contains(&provider.name.len())
                && provider
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                && crypto::valid(&provider.client_id, 256)
                && crypto::valid(&provider.client_secret, 4096)
                && !redirect.path().contains("//")
                && (redirect.path() == "/" || !redirect.path().ends_with('/'))
                && redirect
                    .path()
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._~/-".contains(&b)),
            "Invalid OIDC client"
        );
        let binding = [
            &provider.name[..],
            &provider.issuer,
            &provider.client_id,
            &provider.authorization_url,
            &provider.token_url,
            &provider.jwks_url,
            &provider.redirect_uri,
        ]
        .join("\0");
        Ok(Self {
            cookie: format!("__Host-{}-oidc", provider.name),
            origin: redirect.origin().ascii_serialization(),
            path: redirect.path().to_owned(),
            binding,
            http: protocol::transport(provider.ca_pem.as_deref())?,
            provider,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct Pending {
    started: i64,
    state: String,
    nonce: String,
    verifier: String,
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
    error: Option<String>,
    iss: Option<String>,
}

struct Request {
    providers: Rc<Providers>,
    path: String,
    navigation: Option<Navigation>,
    signal: CancellationToken,
}

fn now() -> Outcome<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| d.as_millis().try_into().ok())
        .ok_or(Error::Unavailable)
}

type Proof = (String, String, Callback);

impl Request {
    fn resolve(&self, name: &str) -> Outcome<(&Registered, &Navigation)> {
        if self.signal.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let provider = self
            .providers
            .configured
            .get(name)
            .ok_or(Error::Forbidden)?;
        let nav = self
            .navigation
            .as_ref()
            .filter(|nav| nav.origin == provider.origin && nav.allowed(&provider.cookie))
            .ok_or(Error::Forbidden)?;
        Ok((provider, nav))
    }

    fn prepare(&self, (name, callback): (String, String)) -> Outcome<Value> {
        let (provider, nav) = self.resolve(&name)?;
        if !nav.get || callback != provider.path {
            return Err(Error::Forbidden);
        }
        let flow = Pending {
            started: now()?,
            state: crypto::generate([])?,
            nonce: crypto::generate([])?,
            verifier: crypto::generate([])?,
        };
        let raw = Zeroizing::new(serde_json::to_vec(&flow).map_err(|_| Error::Unavailable)?);
        let sealed = crypto::seal(&self.providers.key, &provider.binding, &raw)?;
        let mut opening = json!({ "state":flow.state, "sealed":sealed });
        if let Some(state) = self.browser_state(provider, nav) {
            opening["previous"] = Value::String(state);
        }
        Ok(opening)
    }

    fn browser_state(&self, provider: &Registered, nav: &Navigation) -> Option<String> {
        let cookie = nav.read(&provider.cookie)?;
        let raw = crypto::unseal(
            &self.providers.key,
            &format!("{}\0browser", provider.binding),
            cookie,
        )
        .ok()?;
        let state = std::str::from_utf8(&raw).ok()?;
        crypto::decode::<32>(state)?;
        Some(state.to_owned())
    }

    fn cancel(&self, (name,): (String,)) -> Outcome<Value> {
        let (provider, nav) = self.resolve(&name)?;
        let previous = self.browser_state(provider, nav);
        nav.cancel(&provider.cookie).map_err(|_| Error::Forbidden)?;
        Ok(match previous {
            None => json!({"$variant":"None"}),
            Some(state) => json!({"$variant":"Some","value":state}),
        })
    }

    fn opened(&self, provider: &Registered, encrypted: &str) -> Outcome<Pending> {
        let raw = crypto::unseal(&self.providers.key, &provider.binding, encrypted)?;
        let flow: Pending = serde_json::from_slice(&raw).map_err(|_| Error::InvalidRecord)?;
        if !(0..300_000).contains(&now()?.saturating_sub(flow.started)) {
            return Err(Error::InvalidRecord);
        }
        Ok(flow)
    }

    fn navigate(&self, (name, encrypted): (String, String)) -> Outcome<Value> {
        let (provider, navigation) = self.resolve(&name)?;
        let flow = self.opened(provider, &encrypted)?;
        let url = protocol::authorize(&provider.provider, &flow).map_err(|_| Error::Unavailable)?;
        let cookie = crypto::seal(
            &self.providers.key,
            &format!("{}\0browser", provider.binding),
            flow.state.as_bytes(),
        )?;
        navigation
            .begin(&provider.cookie, &cookie, 300, &url)
            .map_err(|_| Error::Forbidden)?;
        Ok(json!({}))
    }

    fn check(&self, name: &str, response: &Callback) -> Outcome<(&Registered, &Navigation)> {
        let (provider, nav) = self.resolve(name).map_err(|_| Error::Rejected)?;
        let browser = self.browser_state(provider, nav).ok_or(Error::Rejected)?;
        let parameter = |name| nav.parameter(name).map_err(|_| Error::Rejected);
        if !nav.get
            || self.path != provider.path
            || !bool::from(response.state.as_bytes().ct_eq(browser.as_bytes()))
            || response.code.is_some() == response.error.is_some()
            || !response
                .code
                .as_ref()
                .or(response.error.as_ref())
                .is_some_and(|s| crypto::valid(s, 4096))
            || response
                .iss
                .as_ref()
                .is_some_and(|iss| iss != &provider.provider.issuer)
            || parameter("state")?.as_ref() != Some(&response.state)
            || parameter("code")? != response.code
            || parameter("error")? != response.error
            || parameter("iss")? != response.iss
            || parameter("access_token")?.is_some()
            || parameter("id_token")?.is_some()
            || parameter("response")?.is_some()
        {
            return Err(Error::Rejected);
        }
        Ok((provider, nav))
    }

    async fn redeem(&self, (name, encrypted, response): Proof) -> Outcome<Value> {
        let (provider, nav) = self.check(&name, &response)?;
        let code = response.code.ok_or(Error::Rejected)?;
        let flow = self.opened(provider, &encrypted)?;
        if response.state != flow.state {
            return Err(Error::Rejected);
        }
        let claims = tokio::select! {
            biased;
            _ = self.signal.cancelled() => return Err(Error::Cancelled),
            result = protocol::redeem(provider, &flow, code) => result?,
        };
        if self.signal.is_cancelled() {
            return Err(Error::Cancelled);
        }
        nav.verified(&provider.cookie)
            .map_err(|_| Error::Forbidden)?;
        Ok(claims)
    }
}
