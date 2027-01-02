//! Prepare the response schema before binding. Only request decoding
//! produces client errors. Bad handler output is always a server error.
use crate::schema::Document;
use anyhow::{Context, Result, bail};
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Response, header};
use serde_json::{Value, json};
use voyd_abi::{Metadata, data};
use voyd_runtime::Machine;

const PLAIN: &str = "text/plain; charset=utf-8";
const JSON: &str = "application/json; charset=utf-8";
const HTML: &str = "text/html; charset=utf-8";

#[derive(Clone)]
pub struct Reply {
    pub status: u16,
    pub body: Bytes,
    pub media: header::HeaderValue,
    pub allow: Option<String>,
    pub headers: header::HeaderMap,
}
impl Reply {
    pub fn new(body: impl Into<Bytes>, media: &'static str, status: u16) -> Self {
        Self {
            status,
            body: body.into(),
            media: header::HeaderValue::from_static(media),
            allow: None,
            headers: header::HeaderMap::new(),
        }
    }
    pub fn text(body: &'static str, status: u16) -> Self {
        Self::new(body, PLAIN, status)
    }
    pub fn json(data: &Value, status: u16) -> Result<Self> {
        Ok(Self::new(data::encode_json(data)?, JSON, status))
    }
    pub fn http(self, head: bool) -> Response<Full<Bytes>> {
        let mut builder = Response::builder()
            .status(self.status)
            .header("x-content-type-options", "nosniff");
        let no_content = matches!(self.status, 204 | 205 | 304);
        if !no_content {
            builder = builder
                .header(header::CONTENT_TYPE, self.media)
                .header(header::CONTENT_LENGTH, self.body.len());
        }
        if let Some(allow) = self.allow {
            builder = builder.header(header::ALLOW, allow)
        }
        if self.status == 413 {
            builder = builder.header(header::CONNECTION, "close")
        }
        for (name, field) in &self.headers {
            builder = builder.header(name, field);
        }
        let body = if head || no_content {
            Bytes::new()
        } else {
            self.body
        };
        builder
            .body(Full::new(body))
            .expect("checked status, media and methods")
    }
}

#[derive(Debug)]
struct Rejection {
    status: u16,
    message: String,
}
impl std::fmt::Display for Rejection {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Rejection {}
pub fn reject(status: u16, message: impl Into<String>) -> anyhow::Error {
    Rejection {
        status,
        message: message.into(),
    }
    .into()
}
pub fn bad(message: impl Into<String>) -> anyhow::Error {
    reject(400, message)
}
pub fn failure(error: anyhow::Error, private: bool) -> Reply {
    if let Some(err) = error.downcast_ref::<Rejection>() {
        return Reply::json(&json!({"error":err.message}), err.status).expect("string");
    }
    if let Some(err) = error.downcast_ref::<voyd_runtime::InvalidInput>() {
        return Reply::json(&json!({"error":err.to_string()}), 400).expect("string");
    }
    if private {
        eprintln!("Voyd request failed (details redacted)");
    } else {
        eprintln!("Voyd request failed: {error:#}");
    }
    Reply::text("Internal server error", 500)
}

pub struct Output {
    variants: Vec<Alternative>,
    union: bool,
}
struct Alternative {
    id: String,
    shape: String,
    view: Option<String>,
}
impl Output {
    pub fn prepare(
        meta: &Metadata,
        shape: &str,
        api: &mut Document,
        operation: &mut Value,
    ) -> Result<Self> {
        let mut variants = vec![];
        let choices = meta
            .types
            .get(shape)
            .map(|ty| ty.variants.as_slice())
            .unwrap_or_default();
        let mut content = json!({});
        let mut status = false;
        for key in choices
            .iter()
            .map(String::as_str)
            .chain(choices.is_empty().then_some(shape))
        {
            let id = meta.canonical(key);
            meta.check_data(key)?;
            let mut view = None;
            match id {
                "void" => {}
                "String" => add(&mut content, "text/plain", json!({"type":"string"})),
                "Bytes" => add(
                    &mut content,
                    "application/octet-stream",
                    json!({"type":"string","format":"binary"}),
                ),
                "pkg::web::Response" => {
                    status = true;
                    add(&mut content, "text/plain", json!({"type":"string"}));
                    content["text/html"] = json!({"schema":{"type":"string"}});
                }
                _ if id.starts_with("pkg::vx::tree::Html::") => {
                    view = Some(meta.info(id)?.name.clone());
                    content["text/html"] = json!({"schema":{"type":"string"}});
                }
                _ if id.starts_with("pkg::web::Json<") => {
                    status = true;
                    add(
                        &mut content,
                        "application/json",
                        api.schema(meta, &meta.field("value", key)?.ty)?,
                    );
                }
                _ => bail!("Unsupported route response {id}. Wrap a data value with json()."),
            }
            variants.push(Alternative {
                id: id.into(),
                shape: key.into(),
                view,
            });
        }
        let replies = &mut operation["responses"];
        if shape == "void" {
            replies["204"] = json!({"description":"No content"});
        } else {
            replies["200"] = json!({"description":"Successful response","content":content});
        }
        if status {
            replies["default"] =
                json!({"description":"Status set by the handler","content":content})
        }
        Ok(Self {
            variants,
            union: !choices.is_empty(),
        })
    }

    pub fn encode<M: Machine>(&self, m: &mut M, result: M::Handle, client: bool) -> Result<Reply> {
        let selected = if self.union {
            let id = m.type_id(&result)?;
            self.variants
                .iter()
                .find(|v| v.id == id)
                .with_context(|| format!("Unexpected response type {id}"))?
        } else {
            &self.variants[0]
        };
        if selected.id == "void" {
            return Ok(Reply::text("", 204));
        }
        if let Some(name) = &selected.view {
            let mut tree = m.typed_value(&result, &selected.shape)?;
            tree["$variant"] = name.clone().into();
            return Ok(Reply::new(crate::vx::render(tree, client)?, HTML, 200));
        }
        let mut data = m.value(result, &selected.shape)?;
        match selected.id.as_str() {
            "String" => Ok(Reply::new(text(data)?, PLAIN, 200)),
            "Bytes" => Ok(Reply::new(
                data::bytes(&data, "$")?,
                "application/octet-stream",
                200,
            )),
            _ => {
                let status = data["status"]
                    .as_u64()
                    .filter(|n| (200..=599).contains(n))
                    .context("Invalid HTTP response status")? as u16;
                if selected.id == "pkg::web::Response" {
                    let media = header::HeaderValue::from_str(
                        data["content_type"]
                            .as_str()
                            .filter(|value| {
                                (1..=4096).contains(&value.len())
                                    && value.bytes().all(|b| (0x20..=0x7e).contains(&b))
                            })
                            .context("Invalid content type")?,
                    )?;
                    Ok(Reply {
                        media,
                        ..Reply::new(text(data["body"].take())?, PLAIN, status)
                    })
                } else {
                    Reply::json(&data["value"], status)
                }
            }
        }
    }
}
fn add(content: &mut Value, media: &str, mut schema: Value) {
    let prev = content[media]["schema"].take();
    if !prev.is_null() {
        schema = json!({"anyOf":[prev,schema]});
    }
    content[media] = json!({"schema":schema});
}
fn text(d: Value) -> Result<String> {
    let Value::String(s) = d else {
        bail!("Expected response text")
    };
    Ok(s)
}
