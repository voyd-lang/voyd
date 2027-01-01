//! Native storage grants for typed Voyd keys and collections.
//!
//! The host chooses the database, namespace, collection allowlist and operations.
//! Clone a provider to share its backing store within a process. A new provider
//! starts an independent temporary store, even when reopening durable data.

mod backend;
mod scan;

#[cfg(test)]
mod tests;

use anyhow::{Result, bail, ensure};
use backend::Backend;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path, sync::Arc};
use tokio_util::task::AbortOnDropHandle;
use voyd_runtime::Grants;

const MAX_KEY: usize = 384;
const MAX_COLLECTION: usize = 64;
const MAX_NAMESPACE: usize = 32;
const MAX_ROWS: usize = 1000;
const MAX_VALUE: usize = 8 * 1024 * 1024;
const MAX_BATCH: usize = 16 * 1024 * 1024;
const REVISION: usize = 16;

const OPERATIONS: &[&str] = &[
    "voyd.std.storage.temporary.get",
    "voyd.std.storage.temporary.set",
    "voyd.std.storage.temporary.remove",
    "voyd.std.storage.persistent.get",
    "voyd.std.storage.persistent.set",
    "voyd.std.storage.persistent.remove",
    "voyd.std.storage.collection.get",
    "voyd.std.storage.collection.scan",
    "voyd.std.storage.collection.scan_versioned",
    "voyd.std.storage.collection.commit",
];

#[derive(Clone)]
pub struct Storage(Arc<Provider>);

struct Provider {
    namespace: String,
    collections: HashSet<String>,
    temporary: Backend,
    durable: Box<dyn Database>,
}

impl Storage {
    /// Private in-memory storage, shared only with clones of this instance.
    pub fn memory(namespace: &str, collections: &[String]) -> Result<Self> {
        Self::custom(namespace, collections, || Ok(Box::new(Backend::memory())))
    }

    /// Open a dedicated, host-owned local directory. Only LMDB may modify its
    /// database and lock files. Share one environment per path in a process.
    /// The Node LMDB engine has an incompatible file format. Use separate paths.
    pub fn lmdb(path: &Path, namespace: &str, collections: &[String]) -> Result<Self> {
        Self::custom(namespace, collections, || {
            Ok(Box::new(Backend::lmdb(path)?))
        })
    }

    /// Host validation, partitioning, revisions and temporary storage stay the
    /// same for a linked database. Only the physical transaction layer varies.
    pub fn custom(
        namespace: &str,
        collections: &[String],
        open: impl FnOnce() -> Result<Box<dyn Database>>,
    ) -> Result<Self> {
        ensure!(
            (1..=MAX_NAMESPACE).contains(&namespace.len()),
            "Expected a namespace of 1 to {MAX_NAMESPACE} UTF-8 bytes"
        );
        let mut allowed = HashSet::new();
        for name in collections {
            ensure!(
                (1..=MAX_COLLECTION).contains(&name.len()) && allowed.insert(name.clone()),
                "Expected unique collection names of 1 to {MAX_COLLECTION} UTF-8 bytes"
            );
        }
        let durable = open()?;
        Ok(Self(Arc::new(Provider {
            namespace: namespace.to_owned(),
            collections: allowed,
            temporary: Backend::memory(),
            durable,
        })))
    }

    /// Install a single canonical storage operation on the given grant scope.
    pub fn install(&self, grants: &mut Grants, id: &str) -> Result<()> {
        let Some(&canonical) = OPERATIONS.iter().find(|&&known| known == id) else {
            bail!("Unknown storage operation {id}");
        };
        let operation = &canonical["voyd.std.storage.".len()..];
        let provider = self.0.clone();
        grants.grant(id, move |args| {
            let provider = provider.clone();
            async move {
                // Abort a queued invocation if the owning task disappears.
                // Once running, an atomic transaction can still commit.
                let job =
                    tokio::task::spawn_blocking(move || match provider.run(operation, &args) {
                        Ok(value) => {
                            let mut result = json!({"$variant": "Ok"});
                            result["value"] = value;
                            result
                        }
                        Err(error) => json!({"$variant": "Err", "error": {"$variant": error}}),
                    });
                Ok(AbortOnDropHandle::new(job).await?)
            }
        })
    }

    /// Allow reads and writes for all three storage lifetimes.
    pub fn install_all(&self, grants: &mut Grants) -> Result<()> {
        let mut scoped = grants.clone();
        for id in OPERATIONS {
            self.install(&mut scoped, id)?;
        }
        *grants = scoped;
        Ok(())
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub enum Failure {
    Unavailable,
    Denied,
    QuotaExceeded,
    InvalidKey,
    InvalidRange,
    InvalidCursor,
    Conflict,
    LimitExceeded,
    Failed,
}

pub type Outcome<T> = Result<T, Failure>;

pub type Visitor<'a> = dyn FnMut(&[u8], &[u8]) -> Outcome<bool> + 'a;

/// Synchronous, ordered database primitives. The host runs them on blocking
/// workers. Each method must use one consistent snapshot. Keys are partitioned
/// opaque bytes, and must be ordered lexicographically without normalization.
pub trait Database: Send + Sync {
    fn get(&self, key: &[u8]) -> Outcome<Option<Vec<u8>>>;
    /// Visit [low, high) in the requested order until the visitor returns false.
    fn scan(&self, low: &[u8], high: &[u8], reverse: bool, visit: &mut Visitor<'_>) -> Outcome<()>;
    /// Atomically check all original revisions then apply writes in order.
    /// A failed check or insert must roll back every change.
    fn commit(&self, batch: Batch) -> Outcome<()>;
}

impl Provider {
    fn run(&self, operation: &str, args: &[Value]) -> Outcome<Value> {
        match (operation, args) {
            ("collection.get", [Value::String(name), Value::String(key)]) => {
                let key = self.key(Some(name), key)?;
                match self.durable.get(&key)? {
                    None => Ok(json!({"$variant": "None"})),
                    Some(bytes) => {
                        let (revision, value) = record(&bytes)?;
                        Ok(json!({"$variant": "Some", "value": {
                            "revision": revision_hex(revision), "value": STANDARD.encode(value)
                        }}))
                    }
                }
            }
            ("collection.scan", [Value::String(name), query]) => self.scan(name, query, false),
            ("collection.scan_versioned", [Value::String(name), query]) => {
                self.scan(name, query, true)
            }
            ("collection.commit", [Value::Array(changes)]) => {
                let batch = self.prepare(changes)?;
                self.durable.commit(batch)?;
                Ok(json!({}))
            }
            (_, [Value::String(key), rest @ ..]) => {
                let (area, method) = operation.split_once('.').ok_or(Failure::Failed)?;
                let backend: &dyn Database = match area {
                    "persistent" => self.durable.as_ref(),
                    "temporary" => &self.temporary,
                    _ => return Err(Failure::Failed),
                };
                let key = self.key(None, key)?;
                let data = match (method, rest) {
                    ("get", []) => {
                        return match backend.get(&key)? {
                            None => Ok(json!({"$variant":"None"})),
                            Some(bytes) => {
                                if bytes.len() > MAX_VALUE {
                                    return Err(Failure::LimitExceeded);
                                }
                                let text = String::from_utf8(bytes).map_err(|_| Failure::Failed)?;
                                Ok(json!({"$variant":"Some", "value":text}))
                            }
                        };
                    }
                    ("remove", []) => None,
                    ("set", [Value::String(value)]) if value.len() <= MAX_VALUE => {
                        Some(value.as_bytes().to_vec())
                    }
                    ("set", [Value::String(_)]) => return Err(Failure::LimitExceeded),
                    _ => return Err(Failure::Failed),
                };
                backend.commit(Batch {
                    checks: vec![],
                    writes: vec![Write {
                        key,
                        data,
                        insert: false,
                    }],
                })?;
                Ok(json!({}))
            }
            _ => Err(Failure::Failed),
        }
    }

    /// Length-prefix each scope to allow arbitrary Unicode and embedded NULs.
    /// Leave the final key unframed for byte-ordered LMDB cursor seeks.
    fn prefix(&self, collection: Option<&str>) -> Outcome<Vec<u8>> {
        let mut prefix = Vec::new();
        prefix.extend((self.namespace.len() as u16).to_be_bytes());
        prefix.extend(self.namespace.as_bytes());
        prefix.push(u8::from(collection.is_some()));
        if let Some(name) = collection {
            if name.len() > MAX_COLLECTION || !self.collections.contains(name) {
                return Err(Failure::Denied);
            }
            prefix.extend((name.len() as u16).to_be_bytes());
            prefix.extend(name.as_bytes());
        }
        Ok(prefix)
    }

    fn key(&self, collection: Option<&str>, key: &str) -> Outcome<Vec<u8>> {
        let mut encoded = self.prefix(collection)?;
        if !(1..=MAX_KEY).contains(&key.len()) {
            return Err(Failure::InvalidKey);
        }
        encoded.extend(key.as_bytes());
        Ok(encoded)
    }

    /// Validate and encode all mutations before acquiring a write transaction.
    fn prepare(&self, changes: &[Value]) -> Outcome<Batch> {
        if changes.len() > MAX_ROWS {
            return Err(Failure::LimitExceeded);
        }
        let mut batch = Batch::default();
        let mut remaining = MAX_BATCH;
        for change in changes {
            let text = |field: &str| {
                change
                    .get(field)
                    .and_then(Value::as_str)
                    .ok_or(Failure::Failed)
            };
            let key = self.key(Some(text("collection")?), text("key")?)?;
            match text("$variant")? {
                "CheckRevision" => {
                    let revision = text("revision")?;
                    if revision.len() != REVISION * 2 {
                        return Err(Failure::Conflict);
                    }
                    batch.checks.push((key, revision.to_owned()));
                }
                "Remove" => batch.writes.push(Write {
                    key,
                    data: None,
                    insert: false,
                }),
                kind @ ("Put" | "Insert") => {
                    let encoded = text("value")?;
                    if encoded.len() > MAX_VALUE.div_ceil(3) * 4 {
                        return Err(Failure::LimitExceeded);
                    }
                    let mut data = vec![0; REVISION];
                    getrandom::fill(&mut data).map_err(|_| Failure::Unavailable)?;
                    STANDARD
                        .decode_vec(encoded, &mut data)
                        .map_err(|_| Failure::Failed)?;
                    let size = data.len() - REVISION;
                    if size > MAX_VALUE || size > remaining {
                        return Err(Failure::LimitExceeded);
                    }
                    remaining -= size;
                    batch.writes.push(Write {
                        key,
                        data: Some(data),
                        insert: kind == "Insert",
                    });
                }
                _ => return Err(Failure::Failed),
            }
        }
        Ok(batch)
    }
}

#[derive(Default)]
pub struct Batch {
    pub checks: Vec<(Vec<u8>, String)>,
    pub writes: Vec<Write>,
}

pub struct Write {
    pub key: Vec<u8>,
    /// None means delete. Persist Some bytes verbatim, including any revision.
    pub data: Option<Vec<u8>>,
    pub insert: bool,
}

/// Apply a Batch precondition to the raw value read in the write transaction.
pub fn check_revision(bytes: Option<&[u8]>, expected: &str) -> Outcome<()> {
    if revision_hex(record(bytes.ok_or(Failure::Conflict)?)?.0) == expected {
        Ok(())
    } else {
        Err(Failure::Conflict)
    }
}

fn revision_hex(revision: &[u8; REVISION]) -> String {
    format!("{:032x}", u128::from_be_bytes(*revision))
}

fn record(bytes: &[u8]) -> Outcome<(&[u8; REVISION], &[u8])> {
    let (revision, value) = bytes
        .split_first_chunk::<REVISION>()
        .ok_or(Failure::Failed)?;
    if value.len() > MAX_VALUE {
        return Err(Failure::LimitExceeded);
    }
    Ok((revision, value))
}
