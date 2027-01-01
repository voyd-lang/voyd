//! The embedding host authorizes each application endpoint. Only a session
//! credential accompanies it. Only a step-up challenge can set an MFA binding.
use crate::{AuthClient, Method, Url, credentials::Scope, http};
use anyhow::{Result, anyhow, ensure};
use reqwest::{StatusCode, header::ORIGIN};
use serde_json::Value;

#[derive(Clone)]
pub struct Endpoint {
    client: AuthClient,
    method: Method,
    url: Url,
}

pub struct EndpointReply {
    pub status: u16,
    /// Empty for 204 responses and non-JSON errors such as a guard's 401.
    pub body: Option<Value>,
}

impl AuthClient {
    /// Scope access to a fixed application route outside the auth path.
    /// Choose the method and path in trusted host code, never from guest input.
    pub fn endpoint(&self, method: Method, path: &str) -> Result<Endpoint> {
        ensure!(
            matches!(
                method,
                Method::GET | Method::POST | Method::PUT | Method::PATCH | Method::DELETE
            ),
            "Invalid application method"
        );
        let auth = self.base.path().trim_end_matches('/');
        ensure!(
            path.strip_prefix('/')
                .is_some_and(|p| p.split('/').all(http::segment))
                && path != auth
                && !path.starts_with(self.base.path()),
            "Invalid application path"
        );
        let url = self.base.join(path)?;
        ensure!(
            url.origin() == self.base.origin(),
            "Invalid application origin"
        );
        Ok(Endpoint {
            client: self.clone(),
            method,
            url,
        })
    }
}

impl Endpoint {
    /// Send once. A step-up challenge is returned to the caller for an explicit retry.
    pub async fn request(
        &self,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<EndpointReply> {
        // Avoid leaking query strings, vault errors or response contents in errors.
        self.send(query, body)
            .await
            .map_err(|_| anyhow!("Application request failed"))
    }

    async fn send(&self, query: &[(&str, &str)], body: Option<&Value>) -> Result<EndpointReply> {
        let _guard = self.client.queue.lock().await;
        let mut url = self.url.clone();
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        ensure!(url.as_str().len() <= 8192, "Oversized application URL");
        let mut request = self
            .client
            .http
            .request(self.method.clone(), url)
            .header(ORIGIN, self.url.origin().ascii_serialization())
            .header("X-Voyd-CSRF", "1");
        if let Some(json) = body {
            ensure!(self.method != Method::GET, "Unexpected GET body");
            let data = serde_json::to_vec(json)?;
            ensure!(
                data.len() <= http::MAX_BODY,
                "Oversized application payload"
            );
            request = request
                .header("Content-Type", "application/json")
                .body(data);
        }
        let (mut response, mut cookies) = self.client.send(request, Scope::Application).await?;
        let status = response.status();
        ensure!(!status.is_redirection(), "Unexpected application redirect");
        let body: Option<Value> = if status == StatusCode::NO_CONTENT {
            None
        } else {
            match http::json_body(&mut response).await {
                Ok(bytes) => Some(serde_json::from_slice(&bytes)?),
                Err(_) if !status.is_success() => None,
                Err(error) => return Err(error),
            }
        };
        if status == StatusCode::FORBIDDEN
            && body.as_ref().is_some_and(|v| {
                v["$variant"] == "StepUpRequired"
                    && v["challenge"]["id"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty())
            })
        {
            cookies.adopt_step_up(response.headers(), http::now()?)?;
            self.client.save(cookies).await?;
        }
        Ok(EndpointReply {
            status: status.as_u16(),
            body,
        })
    }
}
