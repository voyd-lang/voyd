#![doc = include_str!("../README.md")]

mod credentials;
mod endpoint;
mod http;
mod interaction;
#[cfg(test)]
mod tests;

use anyhow::{Result, ensure};
use credentials::storage_key;
pub use credentials::{CredentialStore, SystemStore};
pub use endpoint::{Endpoint, EndpointReply};
pub use interaction::{Interaction, InteractionError, NoInteraction, Passkey, UserAgent};
use reqwest::Client;
pub use reqwest::{Method, Url};
use serde_json::{Value, json};
use std::{rc::Rc, sync::Arc, time::Duration};
use tokio::sync::Mutex;
use voyd_runtime::Grants;

/// Clones share one credential store and serialize requests, including account switches.
#[derive(Clone)]
pub struct AuthClient {
    base: Url,
    http: Client,
    profile_key: String,
    // A blocking write can outlive a cancelled invocation. Keep its lock
    // in the worker until completion so a later call cannot read stale data.
    vault: Arc<Mutex<Box<dyn CredentialStore>>>,
    agent: Rc<dyn UserAgent>,
    queue: Arc<Mutex<()>>,
}

fn transport() -> reqwest::ClientBuilder {
    Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(30))
}

impl AuthClient {
    /// Bind the service to a host-chosen origin, path and local profile.
    pub fn open(
        base_url: &str,
        profile: &str,
        vault: impl CredentialStore,
        agent: impl UserAgent,
    ) -> Result<Self> {
        let mut base = Url::parse(base_url)?;
        ensure!(
            http::trusted_https(&base)
                && base.query().is_none()
                && base
                    .path()
                    .split('/')
                    .all(|s| s.is_empty() || http::segment(s)),
            "Expected an HTTPS auth base URL"
        );
        ensure!(!profile.is_empty(), "Expected a local profile name");
        base.set_path(&format!("{}/", base.path().trim_end_matches('/')));
        Ok(Self {
            profile_key: storage_key(base.as_str(), profile),
            base,
            http: transport().build()?,
            vault: Arc::new(Mutex::new(Box::new(vault))),
            agent: Rc::new(agent),
            queue: Arc::new(Mutex::new(())),
        })
    }

    /// A non-interactive client. Use `open` with a native UI for passkeys and OIDC.
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "windows",
        target_os = "linux"
    ))]
    pub fn system(base_url: &str, profile: &str) -> Result<Self> {
        Self::open(base_url, profile, SystemStore, NoInteraction)
    }

    /// Grant the Voyd client operation to this application instance.
    pub fn install(&self, grants: &mut Grants) -> Result<()> {
        ensure!(
            !grants.request_scope && !grants.delegated,
            "Native credentials require a trusted client"
        );
        let client = self.clone();
        grants.grant("voyd.auth.client.invoke", move |args| {
            let client = client.clone();
            async move {
                let [Value::String(action), Value::String(payload)] = args.as_slice() else {
                    anyhow::bail!("Invalid auth call");
                };
                let result = client
                    .invoke(action, payload)
                    .await
                    .unwrap_or_else(|_| error("Unavailable"));
                Ok(Value::String(result.to_string()))
            }
        })
    }

    async fn invoke(&self, action: &str, payload: &str) -> Result<Value> {
        ensure!(payload.len() <= http::MAX_BODY, "Oversized auth payload");
        let mut args: Value = serde_json::from_str(payload)?;
        ensure!(args.is_object(), "Expected an object");
        let _guard = self.queue.lock().await;
        match action {
            "enroll_passkey" | "verify_passkey" | "sign_in_with_passkey" => {
                self.passkey(action, args).await
            }
            "sign_in_with" | "link_provider" | "reauthenticate" => {
                if action == "reauthenticate" && args == json!({}) {
                    args = match self.agent.reauthenticate().await {
                        Ok(input) => input,
                        Err(e) => return Ok(e.reply()),
                    };
                }
                self.interactive(action, &args).await
            }
            "begin_sign_up" => self.post("signup", &args).await,
            "complete_sign_up" => self.post("signup/complete", &args).await,
            "current"
            | "resume"
            | "sign_in"
            | "sign_out"
            | "sign_out_all"
            | "verify_email"
            | "request_password_reset"
            | "reset_password"
            | "change_password"
            | "unlink_provider"
            | "sessions"
            | "revoke_session"
            | "factors"
            | "begin_totp"
            | "confirm_totp"
            | "verify_totp"
            | "use_recovery_code"
            | "regenerate_recovery_codes"
            | "remove_factor" => self.post(action, &args).await,
            _ => Ok(error("Unsupported")),
        }
    }
}

fn error(kind: &str) -> Value {
    json!({"$variant":"Err","error":{"$variant":kind}})
}
