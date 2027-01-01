//! Only the two host-only auth cookies may cross the credential-store boundary.

use anyhow::{Result, anyhow, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::header::{HeaderMap, HeaderValue, SET_COOKIE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{ZeroizeOnDrop, Zeroizing};

/// Trusted platform storage. The client runs each operation off the Tokio event loop.
/// Each key is bound to one application profile and HTTPS base URL.
pub trait CredentialStore: Send + Sync + 'static {
    fn load(&self, key: &str) -> Result<Option<String>>;
    /// Atomically replace a secret or delete it if absent.
    fn store(&self, key: &str, secret: Option<&str>) -> Result<()>;
}

/// Uses the OS keyring on supported targets. No plaintext or memory fallback.
pub struct SystemStore;

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "windows",
    target_os = "linux"
))]
fn platform_entry(key: &str) -> Result<keyring::Entry> {
    // A library in the embedding process can override keyring's global builder.
    // Bind directly to the platform backend selected for this target instead.
    let builder = keyring::default::default_credential_builder();
    Ok(keyring::Entry::new_with_credential(builder.build(
        None,
        "voyd.auth",
        key,
    )?))
}

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "windows",
    target_os = "linux"
))]
impl CredentialStore for SystemStore {
    fn load(&self, key: &str) -> Result<Option<String>> {
        match platform_entry(key)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(anyhow!("Cannot read platform credential")),
        }
    }

    fn store(&self, key: &str, secret: Option<&str>) -> Result<()> {
        let entry = platform_entry(key)?;
        match secret {
            Some(value) => entry.set_password(value)?,
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => (),
                Err(_) => return Err(anyhow!("Cannot remove platform credential")),
            },
        }
        Ok(())
    }
}

pub(crate) fn storage_key(base: &str, profile: &str) -> String {
    // Hex avoids collisions in case-insensitive credential stores.
    let mut hash = Sha256::new();
    hash.update(base);
    hash.update([0]);
    hash.update(profile);
    format!("{:x}", hash.finalize())
}

const SESSION: &str = "__Host-voyd-session";
const FLOW: &str = "__Host-voyd-flow";

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
struct Secret {
    token: String,
    expires: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Cookies {
    session: Option<Secret>,
    flow: Option<Secret>,
}

pub(crate) enum Scope {
    Auth,
    Application,
}

fn validate(value: &str) -> Result<()> {
    ensure!(
        value.len() == 43 && URL_SAFE_NO_PAD.decode(value).is_ok(),
        "Malformed auth credential"
    );
    Ok(())
}

impl Cookies {
    pub fn read(secret: Option<String>, now: u64) -> Result<Self> {
        let Some(secret) = secret else {
            return Ok(Self::default());
        };
        let mut cookies: Self = serde_json::from_str(&Zeroizing::new(secret))?;
        for entry in [&mut cookies.session, &mut cookies.flow] {
            if let Some(cookie) = entry {
                validate(&cookie.token)?;
                if cookie.expires <= now {
                    *entry = None;
                }
            }
        }
        Ok(cookies)
    }

    pub fn encoded(&self) -> Result<Option<Zeroizing<String>>> {
        if self.session.is_none() && self.flow.is_none() {
            return Ok(None);
        }
        Ok(Some(Zeroizing::new(serde_json::to_string(self)?)))
    }

    pub fn header(&self, scope: Scope) -> Result<Option<HeaderValue>> {
        let mut value = Zeroizing::new(String::new());
        for (name, cookie) in [(SESSION, &self.session), (FLOW, &self.flow)] {
            if name == FLOW && matches!(scope, Scope::Application) {
                continue;
            }
            if let Some(cookie) = cookie {
                if !value.is_empty() {
                    value.push_str("; ");
                }
                value.push_str(name);
                value.push('=');
                value.push_str(&cookie.token);
            }
        }
        if value.is_empty() {
            return Ok(None);
        }
        let mut header = HeaderValue::from_str(&value)?;
        header.set_sensitive(true);
        Ok(Some(header))
    }

    /// The application guard issues a new binding for its challenge. A response
    /// outside the auth routes must never set or clear the account credential.
    pub fn adopt_step_up(&mut self, headers: &HeaderMap, now: u64) -> Result<()> {
        let mut challenge = Self::default();
        challenge.apply(headers, now)?;
        ensure!(
            self.session.is_some() && challenge.flow.is_some(),
            "Missing MFA binding"
        );
        self.flow = challenge.flow;
        Ok(())
    }

    /// Parse only our server's restricted Set-Cookie grammar. Never accept a wider scope.
    pub fn apply(&mut self, headers: &HeaderMap, now: u64) -> Result<bool> {
        let mut changed = false;
        for header in headers.get_all(SET_COOKIE) {
            let mut parts = header.to_str()?.split(';').map(str::trim);
            let Some((name, token)) = parts.next().and_then(|s| s.split_once('=')) else {
                continue;
            };
            let entry = match name {
                SESSION => &mut self.session,
                FLOW => &mut self.flow,
                _ => continue,
            };
            let mut age = None;
            let (mut secure, mut http_only, mut root) = (false, false, false);
            for attr in parts {
                let (name, value) = attr.split_once('=').unwrap_or((attr, ""));
                match name.to_ascii_lowercase().as_str() {
                    "secure" => secure = true,
                    "httponly" => http_only = true,
                    "path" => root = value == "/",
                    "max-age" => {
                        ensure!(age.is_none(), "Duplicate Max-Age");
                        age = Some(value.parse::<u64>()?);
                    }
                    "domain" => return Err(anyhow!("Auth cookie must be host-only")),
                    _ => (),
                }
            }
            ensure!(secure && http_only && root, "Malformed auth cookie");
            let age = age.ok_or_else(|| anyhow!("Missing auth cookie lifetime"))?;
            *entry = if age == 0 {
                None
            } else {
                validate(token)?;
                Some(Secret {
                    token: token.to_owned(),
                    expires: now.saturating_add(age),
                })
            };
            changed = true;
        }
        Ok(changed)
    }
}
