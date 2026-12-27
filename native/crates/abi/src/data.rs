//! Rules shared by entry arguments, effect values and HTTP schemas.
use crate::{Metadata, TypeInfo};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fmt;
pub const MAX_DEPTH: usize = 128;

#[derive(Debug)]
pub struct DataError {
    pub category: &'static str,
    pub path: String,
}
impl fmt::Display for DataError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at {}", self.category, self.path)
    }
}
impl std::error::Error for DataError {}
pub fn failure(category: &'static str, path: &str) -> anyhow::Error {
    DataError {
        category,
        path: path.to_owned(),
    }
    .into()
}
pub fn mismatch(path: &str) -> anyhow::Error {
    failure("TypeMismatch", path)
}
pub fn field_path(path: &str, key: &str) -> String {
    if !key.is_empty()
        && key
            .chars()
            .enumerate()
            .all(|(i, c)| c == '_' || c.is_alphabetic() || (i > 0 && c.is_numeric()))
    {
        format!("{path}.{key}")
    } else {
        format!("{path}[{}]", json!(key))
    }
}

pub fn primitive(id: &str) -> bool {
    matches!(
        id,
        "i32" | "i64" | "u32" | "u64" | "bool" | "f32" | "f64" | "void" | "String" | "Bytes"
    )
}

pub fn i32_value(v: &Value, path: &str) -> Result<i32> {
    let n = v.as_f64().ok_or_else(|| mismatch(path))?;
    if f64::from(n as i32) != n {
        return Err(mismatch(path));
    }
    Ok(n as i32)
}
pub fn i64_value(v: &Value, path: &str) -> Result<i64> {
    if let Some(s) = v.as_str() {
        let digits = s.strip_prefix('-').unwrap_or(s);
        if digits.len() <= 19 && digits.bytes().all(|c| c.is_ascii_digit()) {
            return s.parse().map_err(|_| mismatch(path));
        }
    }
    if let Some(n) = v.as_f64()
        && n.abs() <= 9_007_199_254_740_991.
        && n.fract() == 0.
    {
        return Ok(n as i64);
    }
    Err(mismatch(path))
}
pub fn u32_value(v: &Value, path: &str) -> Result<u32> {
    let n = v.as_f64().ok_or_else(|| mismatch(path))?;
    if f64::from(n as u32) != n {
        return Err(mismatch(path));
    }
    Ok(n as u32)
}
pub fn u64_value(v: &Value, path: &str) -> Result<u64> {
    if let Some(s) = v.as_str()
        && s.len() <= 20
        && s.bytes().all(|c| c.is_ascii_digit())
    {
        return s.parse().map_err(|_| mismatch(path));
    }
    if let Some(n) = v.as_f64()
        && (0.0..=9_007_199_254_740_991.).contains(&n)
        && n.fract() == 0.
    {
        return Ok(n as u64);
    }
    Err(mismatch(path))
}
pub fn bytes(v: &Value, path: &str) -> Result<Vec<u8>> {
    STANDARD
        .decode(v.as_str().ok_or_else(|| mismatch(path))?)
        .map_err(|_| mismatch(path))
}
pub fn base64(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

// Match the JSON spelling used by the web SDK, including negative zero
// and JavaScript's fixed/exponential notation thresholds.
pub fn encode_json(value: &impl serde::Serialize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    value.serialize(&mut serde_json::Serializer::with_formatter(
        &mut out, WireFormat,
    ))?;
    Ok(out)
}

struct WireFormat;
impl serde_json::ser::Formatter for WireFormat {
    fn write_f64<W: ?Sized + std::io::Write>(&mut self, w: &mut W, n: f64) -> std::io::Result<()> {
        w.write_all(ryu_js::Buffer::new().format_finite(n).as_bytes())
    }
}

pub fn json_text(value: &impl serde::Serialize) -> Result<String> {
    Ok(String::from_utf8(encode_json(value)?)?)
}

pub struct Variant<'a> {
    pub id: &'a str,
    pub tag: &'a str,
    pub wrapped: bool,
}

impl Metadata {
    pub fn variants<'a>(&'a self, info: &'a TypeInfo) -> Result<Vec<Variant<'a>>> {
        info.variants
            .iter()
            .map(|id| {
                let row = self.info(id)?;
                ensure!(
                    row.kind == "object" || row.custom.is_some(),
                    "Expected nominal union member {id}"
                );
                let ambiguous = info.variants.iter().any(|other| {
                    self.canonical(id) != self.canonical(other)
                        && self.types.get(other).is_some_and(|o| o.name == row.name)
                });
                let wrapped =
                    row.custom.is_some() || row.fields.iter().any(|f| f.name == "$variant");
                Ok(Variant {
                    id,
                    tag: if ambiguous {
                        self.canonical(id)
                    } else {
                        &row.name
                    },
                    wrapped,
                })
            })
            .collect()
    }

    pub fn representation<'a>(&'a self, mut id: &'a str) -> Result<&'a str> {
        for _ in 0..=MAX_DEPTH {
            let Some(custom) = self.types.get(id).and_then(|t| t.custom.as_ref()) else {
                return Ok(id);
            };
            id = &custom.representation;
        }
        bail!("Cyclic or excessively deep custom representation")
    }

    /// Close the whole type graph, including empty containers and
    /// unselected variants. Container recursion is legal.
    pub fn check_data(&self, root: &str) -> Result<()> {
        if primitive(root) {
            return Ok(());
        }
        let mut seen = HashSet::new();
        let mut work = vec![root];
        while let Some(id) = work.pop() {
            if !seen.insert(id) || primitive(id) {
                continue;
            }
            let info = self.info(id)?;
            if info.custom.is_some() {
                work.push(self.representation(id)?);
            } else if self.canonical(id).starts_with("Array<") {
                ensure!(
                    info.args.len() == 1,
                    "Invalid array element metadata for {id}"
                );
                work.push(&info.args[0]);
            } else {
                match info.kind.as_str() {
                    "record" | "object" => {
                        for field in &info.fields {
                            ensure!(!field.private, "Expected public DTO fields in {id}");
                            work.push(&field.ty);
                        }
                    }
                    "tuple" => work.extend(info.items()),
                    "union" if !info.variants.is_empty() => {
                        work.extend(self.variants(info)?.into_iter().map(|v| v.id))
                    }
                    _ => bail!("Unsupported boundary type {id}"),
                }
            }
        }
        Ok(())
    }
}
impl TypeInfo {
    pub fn items(&self) -> Vec<&str> {
        if self.args.is_empty() {
            self.fields.iter().map(|f| f.ty.as_str()).collect()
        } else {
            self.args.iter().map(String::as_str).collect()
        }
    }
}
