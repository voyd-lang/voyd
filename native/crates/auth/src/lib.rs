//! Shared auth service. Only trusted request adapters construct its input and
//! apply the private cookie/redirect fields of its reply. Guest-visible data
//! is limited to the typed result. The same engine backs both HTTP hosts.
mod local;
mod mfa;
mod oidc;
mod passkeys;
mod request;
mod sessions;
mod store;

use anyhow::{Result, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sessions::{Session, revoke_all};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use store::{Db, Tx};

#[derive(Clone)]
pub struct AuthService {
    db: Db,
    config: Arc<Value>,
    workers: Arc<tokio::sync::Semaphore>,
    session_workers: Arc<tokio::sync::Semaphore>,
}

impl AuthService {
    /// Use one instance per private LMDB environment. Clone it for each
    /// listener or request. Application storage grants never point at this DB.
    pub fn open(mut config: Value) -> Result<Self> {
        validate(&mut config)?;
        let db = Db::open(Path::new(field(&config, "path")?))?;
        // Prevent accidental deployment using another application's secrets.
        let domain = digest(&format!(
            "voyd.auth.v1\0{}\0{}\0{}",
            field(&config, "origin")?,
            field(&config, "prefix")?,
            field(&config, "secret")?
        ));
        db.write(|tx| match tx.get::<String>("settings", "domain")? {
            Some(value) => {
                ensure!(value == domain, "Auth environment configuration mismatch");
                Ok(())
            }
            None => tx.put("settings", "domain", &domain),
        })?;
        Ok(Self {
            db,
            config: Arc::new(config),
            workers: Arc::new(tokio::sync::Semaphore::new(4)),
            session_workers: Arc::new(tokio::sync::Semaphore::new(32)),
        })
    }

    /// Authentication work (including password hashing, LMDB and provider
    /// calls) runs outside the HTTP loop. Keep the permit until even cancelled
    /// blocking work has completed, so abandoned calls cannot exhaust memory.
    pub async fn handle(&self, input: Value) -> Result<Value> {
        // Password hashes, mailers and upstream providers can block for
        // seconds. Keep identity checks and logout available independently.
        let workers = match input["action"].as_str() {
            Some(
                "user_id" | "current" | "sessions" | "sign_out" | "sign_out_all" | "revoke_session",
            ) => &self.session_workers,
            _ => &self.workers,
        };
        let Ok(permit) = workers.clone().try_acquire_owned() else {
            let error = if input["action"] == "user_id" {
                err("Unavailable")
            } else {
                limited(1)
            };
            return Ok(json!({"result":error}));
        };
        let engine = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            engine
                .process(&input)
                .unwrap_or_else(|_| json!({"result":err("Unavailable")}))
        })
        .await
        .map_err(|_| anyhow::anyhow!("Authentication worker unavailable"))
    }
}

fn validate(config: &mut Value) -> Result<()> {
    let object = config
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("Expected auth config"))?;
    for key in object.keys() {
        ensure!(
            matches!(
                key.as_str(),
                "origin"
                    | "path"
                    | "secret"
                    | "prefix"
                    | "mailer"
                    | "identifierResolver"
                    | "verifyEmailOnSignIn"
                    | "oidc"
                    | "registration"
                    | "mfa"
                    | "invitations"
                    | "passkeys"
                    | "sessionTtlSeconds"
                    | "idleTtlSeconds"
            ),
            "Unknown auth configuration field"
        );
    }
    object.entry("prefix").or_insert(json!("/auth"));
    object.entry("registration").or_insert(json!("open"));
    object.entry("mfa").or_insert(json!("required"));
    object
        .entry("sessionTtlSeconds")
        .or_insert(json!(30 * 86_400));
    object.entry("idleTtlSeconds").or_insert(json!(7 * 86_400));
    for name in ["sessionTtlSeconds", "idleTtlSeconds"] {
        ensure!(
            object[name]
                .as_i64()
                .is_some_and(|v| (60..=31_536_000).contains(&v)),
            "Invalid session TTL"
        );
    }
    for name in ["verifyEmailOnSignIn", "passkeys"] {
        ensure!(
            object.get(name).is_none_or(Value::is_boolean),
            "Invalid auth option"
        );
    }
    for mailer in ["mailer", "identifierResolver"]
        .iter()
        .filter_map(|name| object.get(*name))
    {
        ensure!(
            mailer.as_str().is_some_and(|m| Path::new(m).is_absolute()),
            "Expected absolute executable path"
        );
    }
    if let Some(tokens) = object.get("invitations") {
        ensure!(
            tokens
                .as_array()
                .is_some_and(|a| a.iter().all(|v| v.as_str().is_some_and(token))),
            "Invalid invitation digests"
        );
    }
    ensure!(
        matches!(field(config, "registration")?, "open" | "closed" | "invite"),
        "Invalid registration policy"
    );
    ensure!(
        matches!(field(config, "mfa")?, "required" | "optional"),
        "Invalid MFA policy"
    );
    let prefix = field(config, "prefix")?;
    ensure!(
        prefix.starts_with('/') && prefix.len() <= 200 && prefix[1..].split('/').all(identifier),
        "Expected absolute auth route prefix with path components"
    );
    let origin = field(config, "origin")?;
    let url = url::Url::parse(origin)?;
    ensure!(
        origin == url.origin().ascii_serialization()
            && (url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))),
        "Expected canonical HTTPS origin or loopback HTTP origin"
    );
    ensure!(
        !field(config, "path")?.is_empty(),
        "Expected auth storage path"
    );
    let secret = STANDARD.decode(field(config, "secret")?)?;
    ensure!(
        secret.len() == 32,
        "Auth secret must be 32 random bytes in base64"
    );
    oidc::validate(config)?;
    Ok(())
}

fn token(input: &str) -> bool {
    input.len() == 43 && URL_SAFE_NO_PAD.decode(input).is_ok_and(|v| v.len() == 32)
}

fn identifier(input: &str) -> bool {
    !input.is_empty()
        && input
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn random_id() -> String {
    let mut id = [0; 32];
    OsRng.fill_bytes(&mut id);
    URL_SAFE_NO_PAD.encode(id)
}

pub(crate) fn digest(input: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(input.as_bytes()))
}

pub(crate) fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str> {
    input[key]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("Expected string field {key}"))
}

pub(crate) fn ok(value: Value) -> Value {
    json!({"$variant":"Ok","value":value})
}

pub(crate) fn err(kind: &str) -> Value {
    json!({"$variant":"Err","error":{"$variant":kind}})
}

fn limited(seconds: i64) -> Value {
    json!({"$variant":"Err","error":{"$variant":"RateLimited","retry_after_seconds":seconds}})
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct User {
    pub id: String,
    pub email: Option<String>,
    pub password_hash: Option<String>,
    pub created_at: i64,
}

impl User {
    pub fn new(email: Option<String>, password_hash: Option<String>, now: i64) -> Self {
        Self {
            id: random_id(),
            email,
            password_hash,
            created_at: now,
        }
    }
}

pub(crate) struct Context {
    pub config: Value,
    pub db: Db,
    pub path: String,
    pub now: i64,
    pub registration: String,
    pub mfa_required: bool,
    pub binding: String,
    pub session: Option<Session>,
    pub redirect: Option<String>,
    cookies: Vec<String>,
}

impl Context {
    pub fn rate_limit(
        &self,
        bucket: &str,
        key: &str,
        attempts: i64,
        window_ms: i64,
    ) -> Result<bool> {
        let key = format!("{bucket}:{}", digest(key));
        self.db.write(|tx| {
            let (expires, count) = tx
                .get::<(i64, i64)>("limits", &key)?
                .unwrap_or((self.now + window_ms, 0));
            if count >= attempts {
                return Ok(false);
            }
            tx.put_expiring("limits", &key, &(expires, count + 1), expires)?;
            Ok(true)
        })
    }

    pub fn invite_allowed(&self, tx: &Tx, body: &Value) -> Result<bool> {
        self.invite_hash_allowed(tx, body["invitation"].as_str().map(digest).as_deref())
    }

    pub fn invite_hash_allowed(&self, tx: &Tx, hash: Option<&str>) -> Result<bool> {
        match (self.registration.as_str(), hash) {
            ("Open", _) => Ok(true),
            ("InviteOnly", Some(hash)) => Ok(token(hash)
                && self.config["invitations"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item == hash))
                && tx.get::<bool>("redeemed", hash)?.is_none()),
            _ => Ok(false),
        }
    }

    pub fn consume_invite_hash(&self, tx: &mut Tx, hash: Option<&str>) -> Result<()> {
        if self.registration == "InviteOnly" {
            ensure!(self.invite_hash_allowed(tx, hash)?, "Invalid invitation");
            tx.put("redeemed", hash.unwrap(), &true)?;
        }
        Ok(())
    }
}

#[cfg(test)]
fn test_config() -> Value {
    let mut key = [0; 32];
    OsRng.fill_bytes(&mut key);
    json!({"origin":"https://example.test", "path":"unused", "secret":STANDARD.encode(key), "prefix":"/auth","mfa":"optional"})
}

#[cfg(test)]
fn test_context() -> Context {
    let dir = tempfile::tempdir().unwrap();
    let mut config = test_config();
    config["path"] = json!(dir.path().join("auth"));
    let engine = AuthService::open(config).unwrap();
    let mut context = engine
        .context(
            &json!({"path":"/auth/sign_in","registration":"open","mfa":"optional"}),
            "sign_in",
        )
        .unwrap()
        .unwrap();
    context.db.keep_dir(dir);
    context
}

#[cfg(test)]
mod tests;
