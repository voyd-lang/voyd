//! A directory grant names one directory. A file grant covers only its
//! immediate regular files. Never pass an unchecked guest path to the OS.
use anyhow::Result;
use std::collections::HashSet;
use voyd_runtime::Grants;

pub(super) fn valid_directory(path: &str) -> bool {
    path.split('/').all(component)
}

fn component(name: &str) -> bool {
    !matches!(name, "" | "." | "..") && !name.contains(['/', '\\', ':', '\0'])
}

#[cfg(not(unix))]
pub(super) fn install(_: &mut Grants, _: &str, _: HashSet<String>) -> Result<()> {
    anyhow::bail!("Scoped filesystem grants require a Unix native host")
}

#[cfg(unix)]
pub(super) use unix::install;

#[cfg(unix)]
mod unix {
    use super::*;
    use anyhow::Context;
    use rustix::fd::OwnedFd;
    use rustix::fs::{
        AtFlags, CWD, Dir, FileType, Mode, OFlags, mkdirat, openat, renameat, statat, unlinkat,
    };
    use rustix::io::Errno;
    use serde_json::{Value, json};
    use std::{
        fs::File,
        io::{self, ErrorKind, Read, Write},
        os::unix::fs::MetadataExt,
        sync::Arc,
    };
    use voyd_abi::data;

    pub(crate) fn install(target: &mut Grants, id: &str, roots: HashSet<String>) -> Result<()> {
        let decode: fn(Option<&Value>) -> Result<Op> = match id {
            "voyd.std.fs.read" => |_| Ok(Op::Read),
            "voyd.std.fs.write" => |arg| {
                Ok(Op::Write(data::bytes(
                    arg.context("Expected file contents")?,
                    "$",
                )?))
            },
            "voyd.std.fs.read_dir" => |_| Ok(Op::List),
            "voyd.std.fs.create_dir" => |_| Ok(Op::Create),
            "voyd.std.fs.remove_file" => |_| Ok(Op::RemoveFile),
            "voyd.std.fs.remove_dir" => |_| Ok(Op::RemoveDir),
            "voyd.std.fs.rename" => |arg| {
                Ok(Op::Rename(
                    arg.and_then(Value::as_str)
                        .context("Expected a destination")?
                        .to_owned(),
                ))
            },
            _ => anyhow::bail!("Unknown filesystem grant {id}"),
        };
        let roots = Arc::new(roots);
        target.grant(id, move |args| {
            let roots = Arc::clone(&roots);
            async move {
                let path = args
                    .first()
                    .and_then(Value::as_str)
                    .context("Expected a path")?
                    .to_owned();
                let op = decode(args.get(1))?;
                Ok(
                    tokio::task::spawn_blocking(move || match perform(op, &roots, &path) {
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
            ErrorKind::DirectoryNotEmpty => ("ENOTEMPTY", "Directory is not empty"),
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

    enum Op {
        Read,
        Write(Vec<u8>),
        List,
        Create,
        RemoveFile,
        RemoveDir,
        Rename(String),
    }

    fn name<'a>(root: &str, path: &'a str) -> io::Result<&'a str> {
        path.strip_prefix(root)
            .and_then(|tail| tail.strip_prefix('/'))
            .filter(|name| component(name))
            .ok_or_else(|| ErrorKind::PermissionDenied.into())
    }

    fn perform(op: Op, roots: &HashSet<String>, path: &str) -> io::Result<Value> {
        let path = match op {
            Op::List | Op::Create | Op::RemoveDir => path.strip_suffix('/').unwrap_or(path),
            _ => path,
        };
        // Match the directory itself or the exact parent of a single entry.
        let root = match op {
            Op::List | Op::Create => path,
            _ => path.rsplit_once('/').ok_or(ErrorKind::PermissionDenied)?.0,
        };
        if !roots.contains(root) {
            return Err(ErrorKind::PermissionDenied.into());
        }
        match op {
            Op::Create | Op::List => {
                let dir = directory(root, matches!(op, Op::Create))?;
                if matches!(op, Op::List) {
                    return list(dir);
                }
            }
            Op::Read | Op::Write(_) => {
                let file = name(root, path)?;
                let dir = directory(root, false)?;
                let mut file = child(&dir, file, matches!(op, Op::Write(_)))?;
                if let Op::Write(bytes) = op {
                    file.set_len(0)?;
                    file.write_all(&bytes)?;
                } else {
                    let mut contents = Vec::new();
                    file.read_to_end(&mut contents)?;
                    return Ok(Value::String(data::base64(&contents)));
                }
            }
            Op::RemoveDir => {
                let entry = name(root, path)?;
                let dir = directory(root, false)?;
                match kind(&dir, entry)? {
                    FileType::Directory => (),
                    FileType::RegularFile => return Err(ErrorKind::NotADirectory.into()),
                    _ => return Err(ErrorKind::PermissionDenied.into()),
                }
                unlinkat(&dir, entry, AtFlags::REMOVEDIR)?;
            }
            Op::RemoveFile => {
                let entry = name(root, path)?;
                let dir = directory(root, false)?;
                regular(&dir, entry, false)?;
                unlinkat(&dir, entry, AtFlags::empty())?;
            }
            Op::Rename(to) => {
                // Authorize both names before looking up either. Neither
                // renameat nor unlinkat follows a replaced final symlink.
                let source = name(root, path)?;
                let target = name(root, &to)?;
                let dir = directory(root, false)?;
                regular(&dir, source, false)?;
                regular(&dir, target, true)?;
                renameat(&dir, source, &dir, target)?;
            }
        }
        Ok(json!({}))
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

    fn regular(dir: &OwnedFd, name: &str, allow_missing: bool) -> io::Result<()> {
        let info = match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(info) => info,
            Err(Errno::NOENT) if allow_missing => return Ok(()),
            Err(err) => return Err(err.into()),
        };
        match FileType::from_raw_mode(info.st_mode) {
            FileType::RegularFile if info.st_nlink == 1 => Ok(()),
            FileType::Directory => Err(ErrorKind::IsADirectory.into()),
            _ => Err(ErrorKind::PermissionDenied.into()),
        }
    }

    fn child(dir: &OwnedFd, name: &str, write: bool) -> io::Result<File> {
        regular(dir, name, write)?;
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
