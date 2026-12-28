//! A directory grant names one directory. A file grant covers only its
//! immediate regular files. Never pass an unchecked guest path to the OS.
use anyhow::Result;
use voyd_runtime::Grants;

pub(super) fn valid_directory(path: &str) -> bool {
    path.split('/').all(component)
}

fn component(name: &str) -> bool {
    !matches!(name, "" | "." | "..") && !name.contains(['/', '\\', ':', '\0'])
}

#[cfg(not(unix))]
pub(super) fn install(_: &mut Grants, _: &str, _: String) -> Result<()> {
    anyhow::bail!("Scoped filesystem grants require a Unix native host")
}

#[cfg(unix)]
pub(super) use unix::install;

#[cfg(unix)]
mod unix {
    use super::*;
    use anyhow::Context;
    use rustix::fd::OwnedFd;
    use rustix::fs::{AtFlags, CWD, Dir, FileType, Mode, OFlags, mkdirat, openat, statat};
    use rustix::io::Errno;
    use serde_json::{Value, json};
    use std::{
        fs::File,
        io::{self, ErrorKind, Read, Write},
        os::unix::fs::MetadataExt,
    };
    use voyd_abi::data;

    pub(crate) fn install(target: &mut Grants, id: &str, root: String) -> Result<()> {
        let op = match id {
            "voyd.std.fs.read" => Op::Read,
            "voyd.std.fs.write" => Op::Write,
            "voyd.std.fs.read_dir" => Op::List,
            "voyd.std.fs.create_dir" => Op::Create,
            _ => anyhow::bail!("Unknown filesystem grant {id}"),
        };
        target.grant(id, move |args| {
            let root = root.clone();
            async move {
                let path = args
                    .first()
                    .and_then(Value::as_str)
                    .context("Expected a path")?
                    .to_owned();
                let bytes = if matches!(op, Op::Write) {
                    data::bytes(args.get(1).context("Expected file contents")?, "$")?
                } else {
                    Vec::new()
                };
                Ok(
                    tokio::task::spawn_blocking(move || match perform(op, &root, &path, &bytes) {
                        Ok(value) => json!({"$variant": "Ok", "value": value}),
                        Err(error) => failure(&path, error.kind()),
                    })
                    .await?,
                )
            }
        })
    }

    fn failure(path: &str, error: ErrorKind) -> Value {
        let (code, reason) = match error {
            ErrorKind::NotFound => ("ENOENT", "Path does not exist"),
            ErrorKind::PermissionDenied => ("EACCES", "Access denied"),
            ErrorKind::IsADirectory => ("EISDIR", "Expected a regular file"),
            ErrorKind::NotADirectory => ("ENOTDIR", "Expected a directory"),
            ErrorKind::InvalidData => ("UTF8", "Directory contains a non-UTF-8 name"),
            ErrorKind::StorageFull => ("ENOSPC", "No space left"),
            ErrorKind::ReadOnlyFilesystem => ("EROFS", "Read-only filesystem"),
            _ => ("EIO", "I/O error"),
        };
        json!({
            "$variant": "Err",
            "error": {"code": code, "message": format!("{reason}: {path}")}
        })
    }

    #[derive(Clone, Copy)]
    enum Op {
        Read,
        Write,
        List,
        Create,
    }

    fn perform(op: Op, root: &str, path: &str, bytes: &[u8]) -> io::Result<Value> {
        match op {
            Op::Create | Op::List => {
                if path.strip_suffix('/').unwrap_or(path) != root {
                    return Err(ErrorKind::PermissionDenied.into());
                }
                let dir = directory(root, matches!(op, Op::Create))?;
                if matches!(op, Op::Create) {
                    Ok(json!({}))
                } else {
                    list(dir)
                }
            }
            Op::Read | Op::Write => {
                let name = path
                    .strip_prefix(root)
                    .and_then(|tail| tail.strip_prefix('/'))
                    .filter(|name| component(name))
                    .ok_or(ErrorKind::PermissionDenied)?;
                let dir = directory(root, false)?;
                let mut file = child(&dir, name, matches!(op, Op::Write))?;
                if matches!(op, Op::Write) {
                    file.set_len(0)?;
                    file.write_all(bytes)?;
                    Ok(json!({}))
                } else {
                    let mut contents = Vec::new();
                    file.read_to_end(&mut contents)?;
                    Ok(Value::String(data::base64(&contents)))
                }
            }
        }
    }

    fn directory(root: &str, create: bool) -> io::Result<OwnedFd> {
        // Hold each parent open while resolving the next single component.
        let dirs = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
        let mut dir = openat(CWD, ".", dirs, Mode::empty())?;
        let mut parts = root.split('/').peekable();
        while let Some(part) = parts.next() {
            if create && parts.peek().is_none() {
                match mkdirat(&dir, part, Mode::from_raw_mode(0o777)) {
                    Ok(()) | Err(Errno::EXIST) => (),
                    Err(err) => return Err(err.into()),
                }
            }
            if kind(&dir, part)? == FileType::Symlink {
                return Err(ErrorKind::PermissionDenied.into());
            }
            dir = openat(&dir, part, dirs, Mode::empty())?;
        }

        Ok(dir)
    }

    fn list(dir: OwnedFd) -> io::Result<Value> {
        let mut entries = Vec::new();
        for entry in Dir::read_from(&dir)? {
            let entry = entry?;
            let name = entry
                .file_name()
                .to_str()
                .map_err(|_| ErrorKind::InvalidData)?;
            if matches!(name, "." | "..") {
                continue;
            }
            entries.push((name.to_owned(), kind(&dir, name)?));
        }
        entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let values = entries.into_iter().map(|(name, ty)| {
            json!({
                "name": name,
                "is_file": ty == FileType::RegularFile,
                "is_dir": ty == FileType::Directory,
            })
        });
        Ok(Value::Array(values.collect()))
    }

    fn child(dir: &OwnedFd, name: &str, write: bool) -> io::Result<File> {
        match kind(dir, name) {
            Ok(FileType::RegularFile) => (),
            Ok(FileType::Directory) => return Err(ErrorKind::IsADirectory.into()),
            Ok(_) => return Err(ErrorKind::PermissionDenied.into()),
            Err(Errno::NOENT) if write => (),
            Err(err) => return Err(err.into()),
        }
        let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let (access, mode) = if write {
            (OFlags::WRONLY | OFlags::CREATE, Mode::from_raw_mode(0o666))
        } else {
            (OFlags::RDONLY, Mode::empty())
        };
        let file = File::from(openat(dir, name, flags | access, mode)?);
        let info = file.metadata()?;
        if !info.is_file() || info.nlink() != 1 {
            return Err(ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }

    fn kind(dir: &OwnedFd, name: &str) -> rustix::io::Result<FileType> {
        let info = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
        Ok(FileType::from_raw_mode(info.st_mode))
    }
}
