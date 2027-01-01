use crate::{AuthClient, error, http};
use anyhow::{Result, ensure};
use reqwest::Url;
use serde_json::{Value, json};
use std::{future::Future, pin::Pin};

/// A native host may need its UI thread to complete an interaction.
pub type Interaction<'a, T> = Pin<Box<dyn Future<Output = Result<T, InteractionError>> + 'a>>;

pub enum InteractionError {
    Unsupported,
    Cancelled,
    Failed,
}

impl InteractionError {
    pub(crate) fn reply(self) -> Value {
        error(match self {
            Self::Unsupported => "Unsupported",
            Self::Cancelled => "Cancelled",
            Self::Failed => "Unavailable",
        })
    }
}

pub enum Passkey {
    Register,
    Authenticate,
}

/// Trusted UI integration. A host can implement only the ceremonies it supports.
/// Keep all private keys, secrets and callback URLs outside guest memory.
pub trait UserAgent: 'static {
    /// Open a system authentication session and intercept the app-claimed
    /// HTTPS callback, including the provider's query, before it reaches the server.
    fn authorize(&self, _url: Url, _callback: Url) -> Interaction<'_, Url> {
        Box::pin(async { Err(InteractionError::Unsupported) })
    }

    /// Ask for fresh proof and return {password} or {provider}.
    fn reauthenticate(&self) -> Interaction<'_, Value> {
        Box::pin(async { Err(InteractionError::Unsupported) })
    }

    /// Pass the supplied WebAuthn options to the platform credential manager.
    /// Validate the relying-party association for the given HTTPS origin.
    /// Return the JSON representation of the credential.
    fn passkey(&self, _kind: Passkey, _origin: String, _options: Value) -> Interaction<'_, Value> {
        Box::pin(async { Err(InteractionError::Unsupported) })
    }
}

pub struct NoInteraction;
impl UserAgent for NoInteraction {}

impl AuthClient {
    pub(crate) async fn interactive(&self, action: &str, args: &Value) -> Result<Value> {
        let result = self.post(action, args).await?;
        if result["$variant"] != "Ok" || result["value"]["$variant"] != "Redirecting" {
            return Ok(result);
        }
        let Some(provider) = args["provider"].as_str().filter(|s| http::segment(s)) else {
            return Ok(error("Forbidden"));
        };
        let Some(location) = result["value"]["location"].as_str() else {
            return Ok(error("Unavailable"));
        };
        let authorize = Url::parse(location)?;
        ensure!(http::trusted_https(&authorize), "Invalid authorization URL");
        let callback = self.base.join(&format!("oidc/{provider}/callback"))?;
        match self.agent.authorize(authorize, callback.clone()).await {
            Ok(returned) => self.callback(&callback, returned).await,
            Err(e) => Ok(e.reply()),
        }
    }

    pub(crate) async fn passkey(&self, action: &str, mut args: Value) -> Result<Value> {
        args["purpose"] = json!(action);
        let first = self.post("passkey_start", &args).await?;
        if first["$variant"] != "Ok" {
            return Ok(first);
        }
        let start = &first["value"];
        let options = &start["publicKey"];
        ensure!(
            options.is_object() && start["ceremony_id"].is_string(),
            "Invalid ceremony"
        );
        let kind = if action == "enroll_passkey" {
            Passkey::Register
        } else {
            Passkey::Authenticate
        };
        let origin = self.base.origin().ascii_serialization();
        let credential = match self.agent.passkey(kind, origin, options.clone()).await {
            Ok(value) => value,
            Err(e) => return Ok(e.reply()),
        };
        let finish = json!({"ceremony_id":start["ceremony_id"], "credential":credential});
        self.post(action, &finish).await
    }
}
