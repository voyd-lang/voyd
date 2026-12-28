//! Render and hydrate exactly the same normalized tree. The element policy
//! is generated from the browser renderer so the two allowlists cannot drift.
use crate::generated as policy;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::HashSet, fmt::Write};
use url::Url;

#[derive(Deserialize, Serialize)]
#[serde(tag = "$variant")]
enum Node {
    Text {
        value: String,
    },
    Fragment {
        children: Vec<Node>,
    },
    Element {
        tag: String,
        attrs: Map<String, Value>,
        events: Vec<Event>,
        children: Vec<Node>,
        #[serde(skip_serializing_if = "Option::is_none")]
        key: Option<String>,
    },
}
#[derive(Deserialize, Serialize)]
struct Event {
    event: String,
    message: Value,
}
#[derive(Serialize)]
struct Frame {
    version: u8,
    root: Node,
}

/// Render the same validated nodes as a web response without the page shell.
pub fn grant_vx_renderer(grants: &mut voyd_runtime::Grants) -> Result<()> {
    grants.grant_sync("voyd.std.vx.render", |args| {
        let text = args
            .first()
            .and_then(Value::as_str)
            .context("Expected VX JSON")?;
        Ok(match render_static(text) {
            Ok(value) => serde_json::json!({"$variant": "Ok", "value": value}),
            Err(error) => serde_json::json!({"$variant": "Err", "error": error.to_string()}),
        })
    })
}

fn render_static(text: &str) -> Result<String> {
    let mut root: Node = serde_json::from_str(text)?;
    root.normalize(false)?;
    let mut html = String::new();
    root.html(&mut html);
    Ok(html)
}

pub fn render(tree: Value, client: bool) -> Result<String> {
    let mut root: Node = serde_json::from_value(tree)?;
    root.normalize(false)?;
    let mut page = String::from(concat!(
        "<!doctype html><html><head><meta charset=\"utf-8\">",
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
        "</head><body><div id=\"voyd-app\">"
    ));
    root.html(&mut page);
    page.push_str("</div><script type=\"application/json\" data-voyd-hydration=\"#voyd-app\">");
    for c in voyd_abi::data::json_text(&Frame { version: 1, root })?.chars() {
        match c {
            '<' | '>' | '&' | '\u{2028}' | '\u{2029}' => write!(page, "\\u{:04x}", c as u32)?,
            _ => page.push(c),
        }
    }
    page.push_str("</script>");
    if client {
        page.push_str("<script type=\"module\" src=\"/__voyd/client.js\"></script>")
    }
    page.push_str("</body></html>");
    Ok(page)
}

impl Node {
    fn normalize(&mut self, in_form: bool) -> Result<()> {
        match self {
            Self::Text { value } => check_text(value),
            Self::Fragment { children } => normalize_children(children, in_form),
            Self::Element {
                tag,
                attrs,
                events,
                children,
                key,
            } => {
                ensure!(policy::elements(tag), "Unsupported VX tag");
                ensure!(!(in_form && tag == "form"), "Nested forms are invalid");
                if let Some(k) = key {
                    check_text(k)?;
                }
                check_attributes(tag, attrs, in_form)?;
                let mut names = HashSet::new();
                for event in events {
                    ensure!(
                        policy::event_tags(&event.event, tag) && names.insert(&event.event),
                        "Invalid VX event"
                    );
                }
                normalize_children(children, in_form || tag == "form")?;
                ensure!(
                    !policy::void_tags(tag) || children.is_empty(),
                    "Void element cannot have children"
                );
                if tag == "select"
                    && let Some(Value::String(value)) = attrs.get("value")
                {
                    select_options(children, value);
                }
                if tag == "textarea" {
                    ensure!(
                        children.iter().all(|c| matches!(c, Self::Text { .. })),
                        "Textarea permits only text"
                    );
                    if let Some(Value::String(content)) = attrs.get("value") {
                        if let Some(Self::Text { value }) = children.first() {
                            ensure!(content == value, "Conflicting textarea content");
                        }
                        children.clear();
                        if !content.is_empty() {
                            children.push(Self::Text {
                                value: content.clone(),
                            });
                        }
                    }
                }
                Ok(())
            }
        }
    }

    fn html(&self, out: &mut String) {
        match self {
            Self::Text { value } => escape(value, false, out),
            Self::Fragment { children } => {
                for c in children {
                    c.html(out)
                }
            }
            Self::Element {
                tag,
                attrs,
                children,
                ..
            } => {
                out.push('<');
                out.push_str(tag);
                for (name, value) in attrs {
                    if name == "draggable" {
                        write!(out, " draggable=\"{value}\"").unwrap();
                        continue;
                    }
                    if value == false
                        || matches!(tag.as_str(), "textarea" | "select") && name == "value"
                    {
                        continue;
                    }
                    out.push(' ');
                    if name == "html_for" {
                        out.push_str("for");
                    } else {
                        out.push_str(&name.replacen('_', "-", 1));
                    }
                    if value == true {
                        continue;
                    }
                    out.push_str("=\"");
                    if let Some(s) = value.as_str() {
                        escape(s, true, out)
                    } else {
                        out.push_str(&value.to_string());
                    }
                    out.push('"');
                }
                out.push('>');
                if policy::void_tags(tag) {
                    return;
                }
                // HTML discards the first LF immediately after these tags.
                if matches!(tag.as_str(), "pre" | "textarea")
                    && matches!(children.first(),Some(Self::Text{value}) if value.starts_with('\n'))
                {
                    out.push('\n');
                }
                for c in children {
                    c.html(out)
                }
                out.push_str("</");
                out.push_str(tag);
                out.push('>');
            }
        }
    }
}

fn normalize_children(children: &mut Vec<Node>, in_form: bool) -> Result<()> {
    let items = std::mem::take(children);
    let mut keys = HashSet::new();
    let mut append = |node: Node| -> Result<()> {
        match node {
            Node::Text { value } => {
                if value.is_empty() {
                    return Ok(());
                }
                if let Some(Node::Text { value: previous }) = children.last_mut() {
                    previous.push_str(&value)
                } else {
                    children.push(Node::Text { value })
                }
            }
            other => {
                if let Node::Element { key: Some(k), .. } = &other {
                    ensure!(keys.insert(k.clone()), "Duplicate VX key");
                }
                children.push(other);
            }
        }
        Ok(())
    };
    for mut child in items {
        child.normalize(in_form)?;
        match child {
            Node::Fragment { children: nested } => {
                for item in nested {
                    append(item)?
                }
            }
            other => append(other)?,
        }
    }
    Ok(())
}

fn select_options(children: &mut [Node], current: &str) {
    for child in children {
        let Node::Element {
            tag,
            attrs,
            children,
            ..
        } = child
        else {
            continue;
        };
        if tag == "optgroup" {
            select_options(children, current);
        } else if tag == "option" {
            let text = children
                .iter()
                .filter_map(|child| match child {
                    Node::Text { value } => Some(value.as_str()),
                    _ => None,
                })
                .collect::<String>();
            let selected = attrs.get("value").and_then(Value::as_str).unwrap_or(&text) == current;
            attrs.insert("selected".into(), Value::Bool(selected));
        }
    }
}

fn valid_style(input: &str) -> bool {
    input.split(';').all(|rule| {
        if rule.trim().is_empty() {
            return true;
        }
        let Some((name, value)) = rule.split_once(':') else {
            return false;
        };
        policy::style_properties(name.trim())
            && !value.trim().is_empty()
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".,#% +/-".contains(&b))
    })
}

fn check_attributes(tag: &str, attrs: &Map<String, Value>, in_form: bool) -> Result<()> {
    for (name, value) in attrs {
        ensure!(
            policy::common(name) || policy::additional(tag, name),
            "Unsupported VX attribute"
        );
        let allowed = match name.as_str() {
            key if policy::bool_attributes(key) => value.is_boolean(),
            key if policy::i32_attributes(key) => {
                value.as_i64().is_some_and(|i| i32::try_from(i).is_ok())
            }
            _ => {
                let s = value.as_str().context("Expected attribute text")?;
                check_text(s)?;
                match name.as_str() {
                    "align" => matches!(s, "left" | "center" | "right"),
                    "type" => policy::control_types(tag, s),
                    "style" => valid_style(s),
                    "loading" => matches!(s, "lazy" | "eager"),
                    "src" => matches!(
                        Url::parse("https://voyd.invalid/")?.join(s)?.scheme(),
                        "http" | "https"
                    ),
                    "href" => {
                        policy::protocol(Url::parse("https://voyd.invalid/")?.join(s)?.scheme())
                    }
                    "id" | "name"
                        if in_form
                            && matches!(
                                tag,
                                "input"
                                    | "textarea"
                                    | "button"
                                    | "select"
                                    | "fieldset"
                                    | "output"
                                    | "img"
                            ) =>
                    {
                        !policy::form_properties(s)
                    }
                    _ => true,
                }
            }
        };
        ensure!(allowed, "Invalid VX attribute {name}");
    }
    Ok(())
}
fn check_text(s: &str) -> Result<()> {
    ensure!(!s.contains('\0'), "Invalid HTML null character");
    Ok(())
}
fn escape(value: &str, attribute: bool, out: &mut String) {
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '\r' => out.push_str("&#13;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attribute => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
}
