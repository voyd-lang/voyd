use anyhow::{Result, ensure};
use percent_encoding::percent_decode_str;
use std::borrow::Cow;
use std::collections::HashMap;

pub struct Pattern {
    pub source: String,
    pub key: String,
    pub openapi: String,
    pub positions: HashMap<String, usize>,
    parts: Vec<Option<String>>,
}
impl Pattern {
    pub fn new(path: &str) -> Result<Self> {
        let mut positions = HashMap::new();
        let mut parts = vec![];
        let mut key = Vec::new();
        let mut openapi = Vec::new();
        for (index, segment) in split(path)?.enumerate() {
            if let Some(name) = segment.strip_prefix(':') {
                ensure!(
                    !name.is_empty()
                        && name.bytes().enumerate().all(|(i, b)| b == b'_'
                            || b.is_ascii_alphabetic()
                            || i > 0 && b.is_ascii_digit())
                        && positions.insert(name.to_owned(), index).is_none(),
                    "Invalid or duplicate path parameter in {path}"
                );
                key.push(":");
                openapi.push(format!("{{{name}}}"));
                parts.push(None);
            } else {
                ensure!(
                    valid(segment)
                        && !segment.contains(['{', '}', '?', '#', '%'])
                        && !segment.contains(char::is_whitespace),
                    "Invalid literal in {path}"
                );
                key.push(segment);
                openapi.push(segment.to_owned());
                parts.push(Some(segment.to_owned()));
            }
        }
        Ok(Self {
            source: path.to_owned(),
            key: format!("/{}", key.join("/")),
            openapi: format!("/{}", openapi.join("/")),
            parts,
            positions,
        })
    }
    pub fn matches(&self, path: &[Cow<'_, str>]) -> bool {
        path.len() == self.parts.len()
            && self
                .parts
                .iter()
                .zip(path)
                .all(|(fixed, s)| fixed.as_ref().is_none_or(|f| f == s))
    }
}

pub fn join(prefix: &str, path: &str) -> Result<String> {
    ensure!(path.starts_with('/'), "Expected a rooted path");
    Ok(if prefix == "/" {
        path.into()
    } else if path == "/" {
        prefix.into()
    } else {
        format!("{prefix}{path}")
    })
}
fn split(path: &str) -> Result<impl Iterator<Item = &str>> {
    let rest = path
        .strip_prefix('/')
        .ok_or_else(|| anyhow::anyhow!("Expected a rooted path"))?;
    ensure!(
        !rest.ends_with('/') && !rest.contains("//") && !rest.starts_with('/'),
        "Empty path segment"
    );
    Ok(rest.split_terminator('/'))
}
fn valid(s: &str) -> bool {
    !matches!(s, "." | ".." | "") && !s.contains(['/', '\\', '\0'])
}

pub struct Target<'a> {
    pub segments: Vec<Cow<'a, str>>,
    pub query: Vec<(Cow<'a, str>, Cow<'a, str>)>,
}

impl<'a> Target<'a> {
    pub fn parse(uri: &'a hyper::Uri) -> Result<Self> {
        let mut segments = Vec::new();
        for s in split(uri.path())? {
            let decoded = decode(s, false)?;
            ensure!(valid(&decoded), "Invalid path");
            segments.push(decoded);
        }
        let mut query = Vec::new();
        for field in uri
            .query()
            .unwrap_or("")
            .split('&')
            .filter(|x| !x.is_empty())
        {
            let (k, v) = field.split_once('=').unwrap_or((field, ""));
            query.push((decode(k, true)?, decode(v, true)?));
        }
        Ok(Self { segments, query })
    }
}

fn decode(s: &str, form: bool) -> Result<Cow<'_, str>> {
    if form && s.contains('+') {
        return Ok(Cow::Owned(
            decode(&s.replace('+', " "), false)?.into_owned(),
        ));
    }
    if !s.contains('%') {
        return Ok(Cow::Borrowed(s));
    }
    for (i, _) in s.match_indices('%') {
        let hex = s.as_bytes().get(i + 1..i + 3);
        ensure!(
            hex.is_some_and(|b| b.iter().all(u8::is_ascii_hexdigit)),
            "Malformed percent escape"
        );
    }
    Ok(percent_decode_str(s).decode_utf8()?)
}
