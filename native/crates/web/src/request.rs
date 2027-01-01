//! Bind the typed URL/header readers and body policy once at registration.
use crate::{
    path::{Pattern, Target},
    response::{bad, reject},
    schema::{Document, describe},
};
use anyhow::{Context, Result, ensure};
use http_body_util::{BodyExt, Limited};
use hyper::{
    HeaderMap,
    body::Incoming,
    header::{CONTENT_LENGTH, CONTENT_TYPE},
};
use serde_json::{Map, Value, json};
use voyd_abi::{FieldInfo, Metadata, data};

pub enum Arguments {
    Values(Vec<Value>),
    Scalars(voyd_abi::scalar::Input),
}

pub struct Request {
    pub shape: Option<String>,
    groups: Vec<Group>,
    optional_body: Option<bool>,
}
struct Group {
    name: String,
    members: Vec<Member>,
}
struct Member {
    key: String,
    field: String,
    path: String,
    position: Option<usize>,
    repeated: bool,
    optional: bool,
    scalar: String,
}

impl Request {
    /// A direct typed header read must never bypass the cookie allowlist
    /// or expose a service-owned credential, including on a scalar route.
    pub fn check_credentials(&self, authorization: bool) -> Result<()> {
        for group in self.groups.iter().filter(|group| group.name == "headers") {
            for member in &group.members {
                ensure!(
                    (authorization && member.key == "authorization")
                        || !matches!(
                            member.key.as_str(),
                            "cookie"
                                | "cookie2"
                                | "set-cookie"
                                | "set-cookie2"
                                | "authorization"
                                | "proxy-authorization"
                        ),
                    "Restricted request header: {}",
                    member.key
                );
            }
        }
        Ok(())
    }

    pub fn prepare(
        meta: &Metadata,
        shape: Option<&str>,
        pattern: &Pattern,
        method: &str,
        api: &mut Document,
        operation: &mut Value,
    ) -> Result<Self> {
        let mut groups = vec![];
        let mut params = vec![];
        let mut optional_body = None;
        let mut positions = 0;
        if let Some(ty) = shape {
            meta.check_data(ty)?;
            for field in fields(meta, ty)? {
                if field.name == "body" {
                    ensure!(method != "GET", "GET routes cannot require a request body");
                    optional_body = Some(field.optional);
                    operation["requestBody"] = describe(
                        json!({"required":!field.optional,"content":{"application/json":{"schema":api.schema(meta,&field.ty)?}}}),
                        &field.doc,
                    );
                    continue;
                }
                let group = &field.name;
                ensure!(
                    !field.optional && matches!(group.as_str(), "params" | "headers" | "query"),
                    "Unexpected request field {group}"
                );
                let mut members = vec![];
                for f in fields(meta, &field.ty)? {
                    let (location, key, position) = match group.as_str() {
                        "headers" => (
                            "header",
                            f.name.to_ascii_lowercase().replace('_', "-"),
                            None,
                        ),
                        "params" => {
                            let index = pattern.positions.get(&f.name);
                            ensure!(
                                index.is_some() && !f.optional,
                                "Route path parameters must match params"
                            );
                            positions += 1;
                            ("path", f.name.clone(), index.copied())
                        }
                        _ => ("query", f.name.clone(), None),
                    };
                    let repeated = meta.canonical(&f.ty).starts_with("Array<");
                    ensure!(
                        !repeated || location == "query",
                        "Only query fields can repeat"
                    );
                    let ty = if repeated {
                        &meta.info(&f.ty)?.args[0]
                    } else {
                        &f.ty
                    };
                    let scalar = meta.representation(ty)?;
                    ensure!(
                        data::primitive(scalar) && scalar != "void",
                        "Expected scalar request field {}",
                        f.name
                    );
                    params.push(describe(json!({"name":key,"in":location,"required":!f.optional,"schema":api.schema(meta,&f.ty)?}),&f.doc));
                    members.push(Member {
                        key,
                        field: f.name.clone(),
                        path: format!("$.{group}.{}", f.name),
                        position,
                        repeated,
                        optional: f.optional,
                        scalar: scalar.to_owned(),
                    });
                }
                groups.push(Group {
                    name: group.clone(),
                    members,
                });
            }
        }
        ensure!(
            positions == pattern.positions.len(),
            "Route path parameters must match params"
        );
        operation["parameters"] = Value::Array(params);
        Ok(Self {
            shape: shape.map(str::to_owned),
            groups,
            optional_body,
        })
    }

    pub async fn decode(
        &self,
        target: &Target<'_>,
        headers: &HeaderMap,
        body: Incoming,
        limit: usize,
        layout: Option<&voyd_abi::scalar::Layout>,
    ) -> Result<Arguments> {
        if self.shape.is_none() {
            return Ok(Arguments::Values(vec![]));
        }
        let mut record = Map::new();
        for group in &self.groups {
            let mut nested = Map::new();
            if group.name == "query" {
                for (name, _) in &target.query {
                    if !group.members.iter().any(|f| f.key == *name) {
                        return Err(bad(format!("Unexpected query parameter {name}")));
                    }
                }
            }
            for member in &group.members {
                let item = match &member.position {
                    Some(index) => Some(member.parse(&target.segments[*index])?),
                    None if group.name == "query" => member.read(
                        target
                            .query
                            .iter()
                            .filter(|(name, _)| member.key == *name)
                            .map(|(_, v)| v.as_ref()),
                    )?,
                    None => member.read(
                        headers
                            .get_all(&member.key)
                            .iter()
                            .map(|v| v.to_str().unwrap_or("")),
                    )?,
                };
                if let Some(value) = item {
                    nested.insert(member.field.clone(), value);
                }
            }
            record.insert(group.name.clone(), Value::Object(nested));
        }
        if let Some(optional) = self.optional_body
            && let Some(value) = read_body(headers, body, limit, optional).await?
        {
            // No guest code runs during speculative decoding. The regular
            // parser retains error precedence and paths on every mismatch.
            if self.groups.is_empty()
                && let Some(layout) = layout
                && let Some(input) = crate::json::scalar::decode(layout, &value)
            {
                return Ok(Arguments::Scalars(input));
            }
            record.insert("body".into(), crate::json::parse(&value)?);
        }
        Ok(Arguments::Values(vec![Value::Object(record)]))
    }
}

fn fields<'a>(meta: &'a Metadata, id: &str) -> Result<&'a [FieldInfo]> {
    let info = meta.info(id)?;
    ensure!(
        matches!(info.kind.as_str(), "object" | "record") && info.custom.is_none(),
        "Expected a public record for {id}"
    );
    Ok(&info.fields)
}

impl Member {
    fn read<'a>(&self, mut values: impl Iterator<Item = &'a str>) -> Result<Option<Value>> {
        let Some(first) = values.next() else {
            if self.optional {
                return Ok(None);
            }
            return Err(bad(format!("Missing {}", self.path)));
        };
        if self.repeated {
            let items = std::iter::once(first)
                .chain(values)
                .map(|item| self.parse(item))
                .collect::<Result<Vec<_>>>()?;
            return Ok(Some(Value::Array(items)));
        }
        if values.next().is_some() {
            return Err(bad(format!("Duplicate {}", self.path)));
        }
        Ok(Some(self.parse(first)?))
    }

    fn parse(&self, s: &str) -> Result<Value> {
        let invalid = || bad(format!("Invalid {} at {}", self.scalar, self.path));
        let digits = s.strip_prefix('-').unwrap_or(s);
        match self.scalar.as_str() {
            "String" => Ok(Value::String(s.into())),
            "Bytes" => {
                let v = Value::String(s.into());
                data::bytes(&v, &self.path).map_err(|_| invalid())?;
                Ok(v)
            }
            "bool" => Ok(s.parse::<bool>().map_err(|_| invalid())?.into()),
            "u32" | "u64" => {
                if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(invalid());
                }
                if self.scalar == "u64" {
                    if s.len() > 20 {
                        return Err(invalid());
                    }
                    return Ok(Value::String(s.into()));
                }
                Ok(Value::from(s.parse::<u32>().map_err(|_| {
                    bad(format!("TypeMismatch at {}", self.path))
                })?))
            }
            "i32" | "i64" => {
                if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(invalid());
                }
                if self.scalar == "i64" {
                    if digits.len() > 19 {
                        return Err(invalid());
                    }
                    return Ok(Value::String(s.into()));
                }
                Ok(Value::from(s.parse::<i32>().map_err(|_| {
                    bad(format!("TypeMismatch at {}", self.path))
                })?))
            }
            "f32" | "f64" => {
                if !digits.as_bytes().first().is_some_and(u8::is_ascii_digit)
                    || digits.ends_with('.')
                    || digits.contains(".e")
                    || digits.contains(".E")
                {
                    return Err(invalid());
                }
                let n = s.parse::<f64>().map_err(|_| invalid())?;
                let n = if self.scalar == "f32" {
                    f64::from(n as f32)
                } else {
                    n
                };
                if !n.is_finite() {
                    return Err(invalid());
                }
                Ok(Value::from(n))
            }
            _ => Err(invalid()),
        }
    }
}
async fn read_body(
    headers: &HeaderMap,
    body: Incoming,
    limit: usize,
    optional: bool,
) -> Result<Option<bytes::Bytes>> {
    let large = || reject(413, "Request body exceeds the configured limit");
    if headers
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .is_some_and(|n| n > limit as u64)
    {
        return Err(large());
    }
    let data = Limited::new(body, limit)
        .collect()
        .await
        .map_err(|e| {
            if e.is::<http_body_util::LengthLimitError>() {
                large()
            } else {
                bad("Invalid JSON at $.body")
            }
        })?
        .to_bytes();
    if optional && data.is_empty() {
        return Ok(None);
    }
    let media = headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .context("Content type")?
        .trim()
        .to_ascii_lowercase();
    if media != "application/json" && !media.ends_with("+json") {
        return Err(reject(415, "Expected a JSON request body"));
    }
    Ok(Some(data))
}
