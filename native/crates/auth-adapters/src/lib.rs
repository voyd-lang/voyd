//! Optional typed bindings for the operations declared by pkg::auth.
//! No account model, repository, server, route, or lifecycle is installed.

mod crypto;
mod oidc;
mod passkey;
mod password;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use tokio_util::task::AbortOnDropHandle;
use voyd_runtime::Grants;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default, deserialize_with = "present")]
    key: Option<String>,
    #[serde(default, rename = "relyingParties", deserialize_with = "present")]
    relying_parties: Option<Vec<passkey::RelyingParty>>,
    #[serde(default, deserialize_with = "present")]
    providers: Option<Vec<oidc::Provider>>,
}

fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    reader: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(reader).map(Some)
}

#[derive(Default)]
pub struct Adapters {
    key: Option<Zeroizing<[u8; 32]>>,
    parties: Option<passkey::Parties>,
    providers: Option<oidc::Providers>,
}

#[derive(Clone, Copy, Serialize)]
enum Error {
    Cancelled,
    Forbidden,
    InvalidInput,
    InvalidRecord,
    Rejected,
    RateLimited,
    Unavailable,
}

type Outcome<T> = std::result::Result<T, Error>;

impl Adapters {
    pub fn new(config: Option<Config>) -> Result<Self> {
        let Some(config) = config else {
            return Ok(Self::default());
        };
        let key = config
            .key
            .map(|value| {
                let root = Zeroizing::new(value);
                crypto::decode(&root)
                    .map(Zeroizing::new)
                    .context("Invalid auth adapter configuration")
            })
            .transpose()?;
        let parties = config
            .relying_parties
            .map(passkey::Parties::new)
            .transpose()
            .map_err(|_| anyhow::anyhow!("Invalid auth adapter configuration"))?;
        let providers = config
            .providers
            .map(|values| {
                let root = key.as_ref().context("Expected a private key")?;
                oidc::Providers::new(crypto::derive(root, "oidc")?, values)
            })
            .transpose()
            .map_err(|_| anyhow::anyhow!("Invalid auth adapter configuration"))?;
        Ok(Self {
            key,
            parties,
            providers,
        })
    }

    /// Install only on a live request. There is no shared browser state.
    pub fn request_grants(
        self,
        operations: Vec<String>,
    ) -> Result<Option<voyd_web::RequestGrants>> {
        if operations.is_empty() {
            return Ok(None);
        }
        let providers = self
            .providers
            .context("OIDC requires configured providers in --auth-adapters")?;
        Ok(Some(providers.request_grants(operations)))
    }

    fn secret(&self, purpose: &str) -> Result<Zeroizing<[u8; 32]>> {
        let key = self
            .key
            .as_ref()
            .context("Keyed auth adapters require --auth-adapters <file>")?;
        crypto::derive(key, purpose)
    }

    /// Bind only the chosen operation. The runtime validates the generated
    /// capability ID, signature and wire contract on every call.
    pub fn install(&self, grants: &mut Grants, id: &str) -> Result<()> {
        match id {
            "voyd.auth.password.hash" => password_work(grants, id, password::hash),
            "voyd.auth.password.verify" => password_work(grants, id, password::verify),
            "voyd.auth.password.needs_rehash" => bind(grants, id, password::needs_rehash),
            "voyd.auth.random.generate" => bind(grants, id, crypto::generate),
            "voyd.auth.lookup.digest" => bind(grants, id, crypto::digest),
            "voyd.auth.codes.generate" => {
                let key = self.secret("codes")?;
                bind(grants, id, move |args| crypto::code(&key, args))
            }
            "voyd.auth.codes.verify" => {
                let key = self.secret("codes")?;
                bind(grants, id, move |args| crypto::verify(&key, args))
            }
            "voyd.auth.totp.enroll" => {
                let key = self.secret("totp")?;
                bind(grants, id, move |args| crypto::enroll(&key, args))
            }
            "voyd.auth.totp.match_step" => {
                let key = self.secret("totp")?;
                bind(grants, id, move |args| crypto::match_step(&key, args))
            }
            op if op.starts_with("voyd.auth.passkey.") => self
                .parties
                .as_ref()
                .context("Passkeys require configured relyingParties in --auth-adapters")?
                .install(grants, op),
            _ => bail!("Unsupported adapter operation {id}"),
        }
    }
}

fn reply<T: Serialize>(result: Outcome<T>) -> Value {
    match result {
        Ok(value) => json!({"$variant":"Ok", "value":value}),
        Err(error) => json!({"$variant":"Err","error":{"$variant":error}}),
    }
}

fn arguments<A: DeserializeOwned>(values: Vec<Value>) -> Result<A> {
    serde_json::from_value(Value::Array(values))
        .map_err(|_| anyhow::anyhow!("Invalid adapter arguments"))
}

fn bind<A: DeserializeOwned, T: Serialize>(
    grants: &mut Grants,
    id: &str,
    operation: impl Fn(A) -> Outcome<T> + 'static,
) -> Result<()> {
    grants.grant_sync(id, move |values| Ok(reply(operation(arguments(values)?))))
}

// Never block the HTTP executor on Argon2. A cancelled caller releases
// its slot only when the KDF stops, including already running blocking work.
fn password_work<A: DeserializeOwned + Send + 'static, T: Serialize + Send + 'static>(
    grants: &mut Grants,
    id: &str,
    operation: fn(A) -> Outcome<T>,
) -> Result<()> {
    static SLOTS: Semaphore = Semaphore::const_new(4);
    grants.grant(id, move |values| async move {
        let Ok(permit) = SLOTS.try_acquire() else {
            return Ok(reply::<T>(Err(Error::RateLimited)));
        };
        let input = arguments(values)?;
        let work = AbortOnDropHandle::new(tokio::task::spawn_blocking(move || {
            let _permit = permit;
            operation(input)
        }));
        Ok(reply(work.await.unwrap_or(Err(Error::Unavailable))))
    })
}
