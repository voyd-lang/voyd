//! Transactions own their cursors and copy out only the requested page.
use super::{
    Batch, Failure, MAX_COLLECTION, MAX_KEY, MAX_NAMESPACE, MAX_VALUE, Outcome, REVISION, record,
};
use anyhow::{Result, ensure};
use heed::{
    CommitOrAbort, Database, Env, EnvOpenOptions, MdbError, PutFlags, WithoutTls, types::Bytes,
};
use std::{
    collections::{BTreeMap, HashMap},
    ops::Bound::{Excluded, Included},
    path::Path,
    sync::Mutex,
};

pub(super) enum Backend {
    Memory(Mutex<BTreeMap<Vec<u8>, Vec<u8>>>),
    Lmdb {
        env: Env<WithoutTls>,
        db: Database<'static, Bytes, Bytes>,
    },
}

impl Backend {
    pub fn memory() -> Self {
        Self::Memory(Mutex::new(BTreeMap::new()))
    }

    pub fn lmdb(path: &Path) -> Result<Self> {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(path)?;
        ensure!(
            path.symlink_metadata()?.is_dir(),
            "Use a dedicated storage directory"
        );
        // SAFETY: The trusted host owns the local directory. We keep LMDB's
        // locking and sync defaults, and never modify mapped files directly.
        let env = unsafe {
            EnvOpenOptions::new()
                // Release reader slots with each transaction. Tokio may
                // leave many idle blocking threads alive between requests.
                .read_txn_without_tls()
                .max_dbs(1)
                .map_size(1 << 30)
                .open(path)
        }
        .map_err(|err| match err {
            heed::Error::Mdb(MdbError::VersionMismatch | MdbError::Invalid) => anyhow::Error::new(
                err,
            )
            .context(
                "Incompatible LMDB data directory. Use separate paths for native and Node storage.",
            ),
            _ => err.into(),
        })?;
        // Two length fields, one discriminator, and one extra byte to seek
        // strictly past a cursor in the forward direction.
        ensure!(
            env.max_key_size() >= MAX_NAMESPACE + MAX_COLLECTION + MAX_KEY + 6,
            "The LMDB build has insufficient key capacity for Voyd storage"
        );
        let db = env
            .create_databases_and_commit(env.write_txn()?, |opener, txn| {
                let db = opener.create_database(txn, Some("voyd_storage_v1"))?;
                // LMDB keeps one key per named database in the root. Abort
                // creation if this directory also holds e.g. private auth data.
                let root = opener.create_database::<Bytes, Bytes>(txn, None)?;
                ensure!(root.len(txn)? == 1, "Use a dedicated storage directory");
                Ok::<_, anyhow::Error>(CommitOrAbort::<_, ()>::Commit(db))
            })?
            .unwrap_commit();
        Ok(Self::Lmdb { env, db })
    }

    pub fn get(&self, key: &[u8]) -> Outcome<Option<Vec<u8>>> {
        match self {
            Self::Memory(state) => Ok(state.lock().map_err(|_| Failure::Failed)?.get(key).cloned()),
            Self::Lmdb { env, db } => {
                let txn = env.read_txn()?;
                let data = db.get(&txn, key)?;
                if data.is_some_and(|bytes| bytes.len() > MAX_VALUE + REVISION) {
                    return Err(Failure::LimitExceeded);
                }
                Ok(data.map(<[u8]>::to_vec))
            }
        }
    }

    /// Visit each row of [low, high) until the page is full. Always seek
    /// directly to the start of the requested page in either direction.
    pub fn scan(
        &self,
        low: &[u8],
        high: &[u8],
        reverse: bool,
        mut visit: impl FnMut(&[u8], &[u8]) -> Outcome<bool>,
    ) -> Outcome<()> {
        if low >= high {
            return Ok(());
        }
        let range = (Included(low), Excluded(high));
        match self {
            Self::Memory(state) => {
                let state = state.lock().map_err(|_| Failure::Failed)?;
                let mut rows = state.range::<[u8], _>(range);
                while let Some((key, value)) = if reverse {
                    rows.next_back()
                } else {
                    rows.next()
                } {
                    if !visit(key, value)? {
                        break;
                    }
                }
            }
            Self::Lmdb { env, db } => {
                let txn = env.read_txn()?;
                if reverse {
                    visit_range(db.rev_range(&txn, &range)?, visit)?;
                } else {
                    visit_range(db.range(&txn, &range)?, visit)?;
                }
            }
        }
        Ok(())
    }

    pub fn commit(&self, batch: Batch) -> Outcome<()> {
        match self {
            Self::Memory(state) => {
                let mut state = state.lock().map_err(|_| Failure::Failed)?;
                for (key, expected) in &batch.checks {
                    check(state.get(key).map(Vec::as_slice), expected)?;
                }
                // Simulate insert preconditions in order before first mutation.
                // Only touched keys need staging, even for a large database.
                let mut present = HashMap::new();
                for write in &batch.writes {
                    let exists = present
                        .entry(&write.key)
                        .or_insert_with(|| state.contains_key(&write.key));
                    if write.insert && *exists {
                        return Err(Failure::Conflict);
                    }
                    *exists = write.data.is_some();
                }
                for write in batch.writes {
                    match write.data {
                        Some(value) => state.insert(write.key, value),
                        None => state.remove(&write.key),
                    };
                }
            }
            Self::Lmdb { env, db } => {
                let mut txn = env.write_txn()?;
                for (key, expected) in &batch.checks {
                    check(db.get(&txn, key)?, expected)?;
                }
                for write in batch.writes {
                    if let Some(data) = write.data {
                        let flags = if write.insert {
                            PutFlags::NO_OVERWRITE
                        } else {
                            PutFlags::empty()
                        };
                        db.put_with_flags(&mut txn, flags, &write.key, &data)?;
                    } else {
                        db.delete(&mut txn, &write.key)?;
                    }
                }
                txn.commit()?;
            }
        }
        Ok(())
    }
}

fn visit_range<'a>(
    rows: impl Iterator<Item = heed::Result<(&'a [u8], &'a [u8])>>,
    mut visit: impl FnMut(&[u8], &[u8]) -> Outcome<bool>,
) -> Outcome<()> {
    for row in rows {
        let (key, value) = row?;
        if !visit(key, value)? {
            break;
        }
    }
    Ok(())
}

fn check(bytes: Option<&[u8]>, expected: &str) -> Outcome<()> {
    if super::revision_hex(record(bytes.ok_or(Failure::Conflict)?)?.0) == expected {
        Ok(())
    } else {
        Err(Failure::Conflict)
    }
}

impl From<heed::Error> for Failure {
    fn from(error: heed::Error) -> Self {
        use std::io::ErrorKind;
        match error {
            heed::Error::Mdb(MdbError::KeyExist) => Self::Conflict,
            heed::Error::Mdb(MdbError::MapFull | MdbError::TxnFull) => Self::QuotaExceeded,
            heed::Error::Mdb(MdbError::ReadersFull | MdbError::MapResized) => Self::Unavailable,
            heed::Error::Mdb(MdbError::BadValSize) => Self::InvalidKey,
            heed::Error::Io(error) => match error.kind() {
                ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Self::QuotaExceeded,
                ErrorKind::PermissionDenied => Self::Denied,
                _ => Self::Unavailable,
            },
            _ => Self::Failed,
        }
    }
}
