//! One endpoint and a fixed set of host-selected paths. The redirect policy
//! stays disabled even for OAuth callbacks so credentials never follow a 3xx.
use crate::{
    AuthClient,
    credentials::{Cookies, Scope},
    error,
};
use anyhow::{Result, ensure};
use reqwest::{
    RequestBuilder, Response, StatusCode, Url,
    header::{CACHE_CONTROL, CONTENT_TYPE, COOKIE, ORIGIN},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const MAX_BODY: usize = 1 << 20;

pub(crate) fn segment(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub(crate) fn trusted_https(url: &Url) -> bool {
    url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

pub(crate) fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    result: String,
}

pub(crate) async fn json_body(response: &mut Response) -> Result<Vec<u8>> {
    let json = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"));
    ensure!(json, "Expected JSON from server");
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            body.len() + chunk.len() <= MAX_BODY,
            "Oversized server response"
        );
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

impl AuthClient {
    pub(crate) async fn send(
        &self,
        request: RequestBuilder,
        scope: Scope,
    ) -> Result<(Response, Cookies)> {
        let (vault, key) = (
            self.vault.clone().lock_owned().await,
            self.profile_key.clone(),
        );
        let cookies =
            tokio::task::spawn_blocking(move || Cookies::read(vault.load(&key)?, now()?)).await??;
        let request = request.header(CACHE_CONTROL, "no-store");
        let request = match cookies.header(scope)? {
            Some(value) => request.header(COOKIE, value),
            None => request,
        };
        Ok((request.send().await?, cookies))
    }

    pub(crate) async fn save(&self, cookies: Cookies) -> Result<()> {
        let (vault, key) = (
            self.vault.clone().lock_owned().await,
            self.profile_key.clone(),
        );
        tokio::task::spawn_blocking(move || {
            let secret = cookies.encoded()?;
            vault.store(&key, secret.as_ref().map(|v| v.as_str()))
        })
        .await?
    }

    pub(crate) async fn post(&self, action: &str, payload: &Value) -> Result<Value> {
        let url = self.base.join(action)?;
        ensure!(
            url.origin() == self.base.origin() && url.path().starts_with(self.base.path()),
            "Invalid action"
        );
        let request = self
            .http
            .post(url)
            .header(ORIGIN, self.base.origin().ascii_serialization())
            .header("X-Voyd-CSRF", "1")
            .json(&json!({"payload":payload.to_string()}));
        let (mut response, mut cookies) = self.send(request, Scope::Auth).await?;
        if !response.status().is_success() {
            return Ok(error(match response.status() {
                StatusCode::UNAUTHORIZED => "SessionExpired",
                StatusCode::FORBIDDEN => "Forbidden",
                _ => "Unavailable",
            }));
        }
        let body = json_body(&mut response).await?;
        let reply = serde_json::from_slice::<Reply>(&body)?;
        let result: Value = serde_json::from_str(&reply.result)?;
        ensure!(
            matches!(result["$variant"].as_str(), Some("Ok" | "Err")),
            "Expected auth result"
        );
        let changed = cookies.apply(response.headers(), now()?)?;
        if result["$variant"] == "Ok" && matches!(action, "sign_out" | "sign_out_all") {
            self.save(Cookies::default()).await?;
        } else if changed {
            self.save(cookies).await?;
        }
        Ok(result)
    }

    pub(crate) async fn callback(&self, expected: &Url, returned: Url) -> Result<Value> {
        ensure!(
            trusted_https(&returned)
                && returned.origin() == self.base.origin()
                && returned.path() == expected.path()
                && returned.query().is_some(),
            "Invalid authorization callback"
        );
        let (response, mut cookies) = self.send(self.http.get(returned), Scope::Auth).await?;
        if response.status() != StatusCode::SEE_OTHER {
            return Ok(error("InvalidCredentials"));
        }
        if cookies.apply(response.headers(), now()?)? {
            self.save(cookies).await?;
        }
        let resumed = self.post("resume", &json!({})).await?;
        Ok(match resumed["$variant"].as_str() {
            Some("Err") => resumed,
            _ if resumed["value"]["$variant"] == "Some" => {
                json!({"$variant":"Ok", "value":resumed["value"]["value"]})
            }
            _ => error("ExpiredChallenge"),
        })
    }
}
