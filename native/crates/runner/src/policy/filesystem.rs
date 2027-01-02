//! Match relative paths before doing I/O. Resolve each component without following links.
use anyhow::Result;
use std::collections::HashSet;
use voyd_runtime::Grants;

pub(super) fn pattern(id: &str, scope: &str, group: bool) -> Result<String> {
    let base = scope.strip_suffix("/**").unwrap_or(scope);
    anyhow::ensure!(
        scope
            .split('/')
            .all(|part| component(part) && (part == "**" || !part.contains("**")))
            && !(group && base.contains(['*', '?'])),
        "Invalid filesystem scope {scope}"
    );
    let directory = matches!(id, "voyd.std.fs.read_dir" | "voyd.std.fs.create_dir");
    Ok(if !directory && (group || scope.ends_with("/**")) {
        format!("{scope}/*")
    } else {
        scope.to_owned()
    })
}

#[cfg(unix)]
fn allowed(patterns: &HashSet<String>, path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    parts.iter().all(|part| component(part))
        && patterns.iter().any(|pattern| {
            let rule: Vec<_> = pattern.split('/').collect();
            glob(&rule, &parts, "**", |part, name| {
                glob(
                    &part.chars().collect::<Vec<_>>(),
                    &name.chars().collect::<Vec<_>>(),
                    '*',
                    |ch, value| *ch == '?' || ch == value,
                )
            })
        })
}

// Match components or Unicode scalars with a single wildcard retry position.
#[cfg(unix)]
fn glob<T: PartialEq>(
    pattern: &[T],
    value: &[T],
    star: T,
    equals: impl Fn(&T, &T) -> bool,
) -> bool {
    let (mut p, mut v) = (0, 0);
    let mut retry = None;
    while v < value.len() {
        if pattern.get(p) == Some(&star) {
            p += 1;
            retry = Some((p, v));
        } else if pattern.get(p).is_some_and(|part| equals(part, &value[v])) {
            p += 1;
            v += 1;
        } else if let Some((after, next)) = retry {
            p = after;
            v = next + 1;
            retry = Some((p, v));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|part| *part == star)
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
        os::unix::fs::{FileExt, MetadataExt},
        sync::Arc,
    };
    use voyd_abi::data;

    pub(crate) fn install(target: &mut Grants, id: &str, patterns: HashSet<String>) -> Result<()> {
        let decode: fn(&[Value]) -> Result<Op> = match id {
            "voyd.std.fs.read" => |_| Ok(Op::Read),
            "voyd.std.fs.read_at" => |args| {
                Ok(Op::ReadAt {
                    offset: data::i64_value(args.get(1).context("Expected offset")?, "$")?,
                    max: data::i32_value(args.get(2).context("Expected read size")?, "$")?,
                })
            },
            "voyd.std.fs.write" => |args| Ok(Op::Write(contents(args)?)),
            "voyd.std.fs.append" => |args| Ok(Op::Append(contents(args)?)),
            "voyd.std.fs.read_dir" => |_| Ok(Op::List),
            "voyd.std.fs.create_dir" => |_| Ok(Op::Create),
            "voyd.std.fs.remove_file" => |_| Ok(Op::RemoveFile),
            "voyd.std.fs.remove_dir" => |_| Ok(Op::RemoveDir),
            "voyd.std.fs.rename" => |args| {
                Ok(Op::Rename(
                    args.get(1)
                        .and_then(Value::as_str)
                        .context("Expected a destination")?
                        .to_owned(),
                ))
            },
            _ => anyhow::bail!("Unknown filesystem grant {id}"),
        };
        let patterns = Arc::new(patterns);
        target.grant(id, move |args| {
            let patterns = Arc::clone(&patterns);
            async move {
                let path = args
                    .first()
                    .and_then(Value::as_str)
                    .context("Expected a path")?
                    .to_owned();
                let op = decode(&args)?;
                Ok(
                    tokio::task::spawn_blocking(move || match perform(op, &patterns, &path) {
                        Ok(value) => json!({"$variant": "Ok", "value": value}),
                        Err(error) => failure(&path, error.kind()),
                    })
                    .await?,
                )
            }
        })
    }

    fn contents(args: &[Value]) -> Result<Vec<u8>> {
        data::bytes(args.get(1).context("Expected file contents")?, "$")
    }

    fn failure(path: &str, error: ErrorKind) -> Value {
        let (code, reason) = match error {
            ErrorKind::InvalidInput => ("EINVAL", "Invalid argument"),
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
        ReadAt { offset: i64, max: i32 },
        Append(Vec<u8>),
        Write(Vec<u8>),
        List,
        Create,
        RemoveFile,
        RemoveDir,
        Rename(String),
    }

    fn name<'a>(root: &str, path: &'a str) -> io::Result<&'a str> {
        let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
        if parent != root {
            return Err(ErrorKind::PermissionDenied.into());
        }
        Ok(name)
    }

    fn perform(op: Op, patterns: &HashSet<String>, path: &str) -> io::Result<Value> {
        let path = match op {
            Op::List | Op::Create | Op::RemoveDir => path.strip_suffix('/').unwrap_or(path),
            _ => path,
        };
        if !allowed(patterns, path) || matches!(&op, Op::Rename(to) if !allowed(patterns, to)) {
            return Err(ErrorKind::PermissionDenied.into());
        }
        let root = match op {
            Op::List | Op::Create => path,
            _ => path.rsplit_once('/').map_or("", |pair| pair.0),
        };
        match op {
            Op::Create | Op::List => {
                let dir = directory(root, matches!(op, Op::Create))?;
                if matches!(op, Op::List) {
                    return list(dir);
                }
            }
            Op::Read => {
                let mut contents = Vec::new();
                child(root, path, OFlags::RDONLY)?.read_to_end(&mut contents)?;
                return Ok(Value::String(data::base64(&contents)));
            }
            Op::ReadAt { offset, max } => {
                if offset < 0 || max <= 0 {
                    return Err(ErrorKind::InvalidInput.into());
                }
                let file = child(root, path, OFlags::RDONLY)?;
                if offset as u64 >= file.metadata()?.len() {
                    return Ok(json!({"$variant":"None"}));
                }
                let mut bytes = vec![0; (max as usize).min(65536)];
                let n = file.read_at(&mut bytes, offset as u64)?;
                return Ok(if n == 0 {
                    json!({"$variant":"None"})
                } else {
                    json!({"$variant":"Some", "value":data::base64(&bytes[..n])})
                });
            }
            Op::Write(bytes) => {
                let mut file = child(root, path, OFlags::WRONLY)?;
                file.set_len(0)?;
                file.write_all(&bytes)?;
            }
            Op::Append(bytes) => {
                child(root, path, OFlags::WRONLY | OFlags::APPEND)?.write_all(&bytes)?;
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
        if root.is_empty() {
            return Ok(dir);
        }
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

    fn child(root: &str, path: &str, access: OFlags) -> io::Result<File> {
        let name = name(root, path)?;
        let dir = directory(root, false)?;
        let write = access.contains(OFlags::WRONLY);
        regular(&dir, name, write)?;
        let mut flags = OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | access;
        let mode = if write {
            flags |= OFlags::CREATE;
            Mode::from_raw_mode(0o666)
        } else {
            Mode::empty()
        };
        let file = File::from(openat(&dir, name, flags, mode)?);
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
