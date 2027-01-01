//! Private local storage, completely separate from guest collection grants.
//! Expiry is part of the record. The ordered index only bounds cleanup work.
use anyhow::{Result, ensure};
use heed::{CommitOrAbort, Database, Env, EnvOpenOptions, RoTxn, RwTxn, WithoutTls, types::Bytes};
use serde::{Serialize, de::DeserializeOwned};
use std::path::Path;

type Records = Database<'static, Bytes, Bytes>;

#[derive(Clone)]
pub(crate) struct Db {
    records: Records,
    env: Env<WithoutTls>,
    #[cfg(test)]
    dir: Option<std::sync::Arc<tempfile::TempDir>>,
}

pub(crate) struct Tx<'t> {
    records: Records,
    inner: Transaction<'t>,
    now: i64,
}

enum Transaction<'t> {
    Read(&'t RoTxn<'t>),
    Write(RwTxn<'t>),
}

impl Db {
    #[cfg(test)]
    pub fn keep_dir(&mut self, dir: tempfile::TempDir) {
        self.dir = Some(std::sync::Arc::new(dir));
    }

    pub fn open(path: &Path) -> Result<Self> {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(path)?;
        let meta = path.symlink_metadata()?;
        ensure!(meta.is_dir(), "Use a dedicated auth directory");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                meta.permissions().mode() & 0o077 == 0,
                "Auth directory must be private (0700)"
            );
        }
        // SAFETY: The operator owns a private directory on local storage.
        // All access to its database and lock files must use LMDB.
        let env = unsafe {
            EnvOpenOptions::new()
                // Return reader slots with the transaction, including when
                // Tokio keeps the blocking worker alive for future jobs.
                .read_txn_without_tls()
                .map_size(1 << 30)
                .max_dbs(1)
                .open(path)?
        };
        let records = env
            .create_databases_and_commit(env.write_txn()?, |opener, txn| {
                let records = opener.create_database(txn, Some("voyd_auth_v1"))?;
                let root = opener.create_database::<Bytes, Bytes>(txn, None)?;
                ensure!(root.len(txn)? == 1, "Use a dedicated auth directory");
                Ok::<_, anyhow::Error>(CommitOrAbort::<_, ()>::Commit(records))
            })?
            .unwrap_commit();
        Ok(Self {
            records,
            env,
            #[cfg(test)]
            dir: None,
        })
    }

    pub fn read<T>(&self, f: impl FnOnce(&Tx) -> Result<T>) -> Result<T> {
        let reader = self.env.read_txn()?;
        f(&Tx {
            records: self.records,
            inner: Transaction::Read(&reader),
            now: crate::now_ms(),
        })
    }

    pub fn write<T>(&self, f: impl FnOnce(&mut Tx) -> Result<T>) -> Result<T> {
        let mut tx = Tx {
            records: self.records,
            inner: Transaction::Write(self.env.write_txn()?),
            now: crate::now_ms(),
        };
        tx.sweep()?;
        let value = f(&mut tx)?;
        if let Transaction::Write(writer) = tx.inner {
            writer.commit()?;
        }
        Ok(value)
    }
}

fn prefix(table: &str, key: &str) -> Vec<u8> {
    [table.as_bytes(), &[0], key.as_bytes()].concat()
}

fn expiry_key(key: &[u8], expires: i64) -> Vec<u8> {
    [&[0][..], &expires.to_be_bytes(), key].concat()
}

fn unpack(bytes: &[u8]) -> Result<(i64, &[u8])> {
    ensure!(bytes.len() >= 8, "Invalid auth record");
    Ok((i64::from_be_bytes(bytes[..8].try_into()?), &bytes[8..]))
}

impl Tx<'_> {
    fn reader(&self) -> &RoTxn<'_> {
        match &self.inner {
            Transaction::Read(reader) => reader,
            Transaction::Write(writer) => writer,
        }
    }

    pub fn get<T: DeserializeOwned>(&self, table: &str, key: &str) -> Result<Option<T>> {
        if let Some(bytes) = self.records.get(self.reader(), &prefix(table, key))? {
            let (expires, data) = unpack(bytes)?;
            if expires == 0 || expires > self.now {
                return Ok(Some(serde_json::from_slice(data)?));
            }
        }
        Ok(None)
    }

    pub fn put<T: Serialize + ?Sized>(&mut self, table: &str, key: &str, item: &T) -> Result<()> {
        self.put_expiring(table, key, item, 0)
    }

    pub fn put_expiring<T: Serialize + ?Sized>(
        &mut self,
        table: &str,
        key: &str,
        item: &T,
        expires: i64,
    ) -> Result<()> {
        ensure!(expires >= 0, "Invalid expiry");
        let raw = prefix(table, key);
        let mut bytes = expires.to_be_bytes().to_vec();
        serde_json::to_writer(&mut bytes, item)?;
        self.delete(table, key)?;
        let Transaction::Write(writer) = &mut self.inner else {
            anyhow::bail!("Write outside a transaction");
        };
        if expires != 0 {
            self.records.put(writer, &expiry_key(&raw, expires), &[])?;
        }
        self.records.put(writer, &raw, &bytes)?;
        Ok(())
    }

    pub fn delete(&mut self, table: &str, key: &str) -> Result<()> {
        let raw = prefix(table, key);
        let Transaction::Write(writer) = &mut self.inner else {
            anyhow::bail!("Write outside a transaction");
        };
        if let Some(bytes) = self.records.get(writer, &raw)? {
            let (expires, _) = unpack(bytes)?;
            if expires != 0 {
                self.records.delete(writer, &expiry_key(&raw, expires))?;
            }
            self.records.delete(writer, &raw)?;
        }
        Ok(())
    }

    pub fn list<T: DeserializeOwned>(&self, table: &str, start: &str) -> Result<Vec<(String, T)>> {
        let mut out = Vec::new();
        for row in self
            .records
            .prefix_iter(self.reader(), &prefix(table, start))?
        {
            let (key, bytes) = row?;
            let (expires, data) = unpack(bytes)?;
            if expires == 0 || expires > self.now {
                let key = std::str::from_utf8(&key[table.len() + 1..])?;
                out.push((key.to_owned(), serde_json::from_slice(data)?));
            }
        }
        Ok(out)
    }

    fn sweep(&mut self) -> Result<()> {
        let Transaction::Write(writer) = &mut self.inner else {
            return Ok(());
        };
        let mut keys = Vec::new();
        for row in self.records.prefix_iter(writer, &[0])?.take(64) {
            let (key, _) = row?;
            ensure!(key.len() > 9, "Invalid expiry index");
            if i64::from_be_bytes(key[1..9].try_into()?) > self.now {
                break;
            }
            keys.push(key.to_vec());
        }
        for key in keys {
            self.records.delete(writer, &key[9..])?;
            self.records.delete(writer, &key)?;
        }
        Ok(())
    }
}
