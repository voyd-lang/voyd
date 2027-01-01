//! Staged, allowlisted response metadata. Generic headers cannot overwrite
//! framing, redirect, cookie or credential policy.
use crate::response::{Reply, bad};
use anyhow::{Context, Result, ensure};
use hyper::{
    HeaderMap,
    header::{CACHE_CONTROL, COOKIE, HeaderName, HeaderValue, LOCATION, SET_COOKIE},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashSet, rc::Rc};
use voyd_runtime::Grants;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WebPolicy {
    /// Names that can be read from the request and set on the response.
    pub cookies: Vec<String>,
    /// Typed Authorization header and the dedicated Authorization operation.
    pub authorization: bool,
    /// Exact public origin for protected writes. Never inferred from Host.
    #[serde(default, deserialize_with = "public_origin")]
    pub origin: Option<String>,
    #[serde(rename = "credentialCookies")]
    pub credential_cookies: Vec<String>,
    /// Names reserved for explicitly selected, trusted navigation adapters.
    #[serde(rename = "navigationCookies")]
    pub navigation_cookies: Vec<String>,
    /// Response fields which may be supplied by the guest, case-insensitively.
    pub headers: Vec<String>,
    /// Permit redirects to local rooted paths.
    pub redirects: bool,
}

/// Validated once per listener. Each request shares the name sets and
/// owns only its incoming cookie values and pending response fields.
pub(crate) struct Permissions {
    cookies: Rc<HashSet<String>>,
    credentials: Rc<HashSet<String>>,
    navigation: Rc<HashSet<String>>,
    pub(crate) authorization: bool,
    origin: Option<String>,
    headers: Rc<HashSet<String>>,
    redirects: bool,
}

pub(crate) type Staged = Rc<RefCell<Fields>>;

#[derive(Default)]
pub(crate) struct Fields {
    values: HeaderMap,
    redirect: Option<u16>,
    private: bool,
    credential_fields: HashSet<String>,
    verified_navigation: bool,
    navigation_used: bool,
    cancelled: HashSet<String>,
}

type WebResult<T> = std::result::Result<T, &'static str>;

fn outcome(result: WebResult<()>) -> Value {
    match result {
        Ok(()) => json!({"$variant":"Ok","value":{}}),
        Err(code) => json!({"$variant":"Err","error":{"$variant":code}}),
    }
}

fn public_origin<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

impl WebPolicy {
    pub fn validate(&self) -> Result<()> {
        self.permissions().map(drop)
    }

    pub(crate) fn permissions(&self) -> Result<Permissions> {
        let mut cookies = HashSet::new();
        for name in &self.cookies {
            ensure!(
                cookie_name(name) && cookies.insert(name.clone()),
                "Reserved, duplicate or invalid web cookie name"
            );
        }
        let mut credentials = HashSet::new();
        for name in &self.credential_cookies {
            ensure!(
                cookie_name(name) && !cookies.contains(name) && credentials.insert(name.clone()),
                "Invalid, duplicate or overlapping credential cookie grant"
            );
        }
        let mut navigation = HashSet::new();
        for name in &self.navigation_cookies {
            ensure!(
                cookie_name(name)
                    && name.starts_with("__Host-")
                    && !cookies.contains(name)
                    && !credentials.contains(name)
                    && navigation.insert(name.clone()),
                "Invalid, duplicate or overlapping navigation cookie grant"
            );
        }
        if let Some(origin) = &self.origin {
            let url = url::Url::parse(origin)?;
            ensure!(
                origin.len() <= 2048
                    && url.origin().ascii_serialization() == *origin
                    && (url.scheme() == "https"
                        || url.scheme() == "http" && url.host_str() == Some("localhost")),
                "Expected an exact HTTPS origin or http://localhost"
            );
        } else {
            ensure!(
                credentials.is_empty() && navigation.is_empty(),
                "Credential cookies require a public origin"
            );
        }
        let mut headers = HashSet::new();
        for name in &self.headers {
            ensure!(
                field_name(name) && headers.insert(name.to_ascii_lowercase()),
                "Reserved, duplicate or invalid web response header"
            );
        }
        Ok(Permissions {
            cookies: Rc::new(cookies),
            credentials: Rc::new(credentials),
            navigation: Rc::new(navigation),
            authorization: self.authorization,
            origin: self.origin.clone(),
            headers: Rc::new(headers),
            redirects: self.redirects,
        })
    }
}

/// Restricted host-only binding. Never passed to a guest. Only a trusted
/// adapter may authorize credential delivery on the current GET callback.
#[derive(Clone)]
pub struct Navigation {
    pub origin: String,
    pub get: bool,
    raw: String,
    query: String,
    names: Rc<HashSet<String>>,
    fields: Staged,
}

impl Navigation {
    pub fn allowed(&self, name: &str) -> bool {
        let mut fields = self.fields.borrow_mut();
        fields.private = true;
        !fields.navigation_used
            && !fields.cancelled.contains(name)
            && self.names.contains(name)
            // A lost binding would silently skip cancellation of an existing flow.
            && parse_cookie(&self.raw, name).is_ok_and(|v| v != Some(""))
    }
    pub fn read(&self, name: &str) -> Option<&str> {
        if !self.allowed(name) {
            return None;
        }
        parse_cookie(&self.raw, name)
            .ok()
            .flatten()
            .filter(|v| !v.is_empty())
    }
    pub fn parameter(&self, name: &str) -> Result<Option<String>> {
        let mut found =
            url::form_urlencoded::parse(self.query.as_bytes()).filter(|(key, _)| key == name);
        let value = found.next().map(|(_, v)| v.into_owned());
        ensure!(found.next().is_none(), "Ambiguous navigation parameter");
        Ok(value)
    }
    pub fn cancel(&self, name: &str) -> Result<()> {
        ensure!(
            !self.get && self.allowed(name),
            "Invalid navigation cancellation"
        );
        let mut fields = self.fields.borrow_mut();
        fields.credential(name, "", 0).map_err(anyhow::Error::msg)?;
        // Cancelling one provider must not prevent logout from revoking
        // other providers' flows in the same protected request.
        fields.cancelled.insert(name.to_owned());
        Ok(())
    }

    pub fn begin(&self, name: &str, value: &str, age: i32, destination: &str) -> Result<()> {
        let target = url::Url::parse(destination)?;
        ensure!(
            self.get
                && self.allowed(name)
                && age > 0
                && target.scheme() == "https"
                && target.username().is_empty()
                && target.password().is_none()
                && target.fragment().is_none()
                && target.as_str() == destination
                && destination
                    .bytes()
                    .all(|c| c.is_ascii_graphic() && c != b'\\'),
            "Invalid navigation"
        );
        let mut fields = self.fields.borrow_mut();
        ensure!(fields.redirect.is_none(), "Duplicate navigation");
        fields
            .put(LOCATION, destination, false)
            .map_err(anyhow::Error::msg)?;
        if let Err(e) = fields.credential(name, value, age) {
            fields.values.remove(LOCATION);
            anyhow::bail!(e);
        }
        fields.redirect = Some(303);
        fields.navigation_used = true;
        Ok(())
    }
    pub fn verified(&self, name: &str) -> Result<()> {
        ensure!(
            self.get && self.read(name).is_some(),
            "Missing navigation binding"
        );
        let mut fields = self.fields.borrow_mut();
        fields.credential(name, "", 0).map_err(anyhow::Error::msg)?;
        fields.verified_navigation = true;
        fields.navigation_used = true;
        Ok(())
    }
}

fn protected_request(parts: &hyper::http::request::Parts, origin: &str) -> Result<bool> {
    let headers = &parts.headers;
    let supplied = single(headers, "origin", 2048)?;
    let csrf = single(headers, "x-voyd-csrf", 128)?;
    let site = single(headers, "sec-fetch-site", 128)?;
    Ok(
        matches!(parts.method.as_str(), "POST" | "PUT" | "PATCH" | "DELETE")
            && supplied == Some(origin)
            && csrf == Some("1")
            && site.is_none_or(|v| v == "same-origin"),
    )
}

impl Permissions {
    pub(crate) fn navigation(
        &self,
        parts: &hyper::http::request::Parts,
        fields: &Staged,
    ) -> Result<Option<Navigation>> {
        if self.navigation.is_empty() {
            return Ok(None);
        }
        let origin = self.origin.clone().context("Missing public origin")?;
        let get = parts.method == hyper::Method::GET;
        if !get && !protected_request(parts, &origin)? {
            return Ok(None);
        }
        Ok(Some(Navigation {
            origin,
            get,
            raw: single(&parts.headers, "cookie", 16384)?
                .unwrap_or("")
                .to_owned(),
            query: parts.uri.query().unwrap_or("").to_owned(),
            names: self.navigation.clone(),
            fields: fields.clone(),
        }))
    }

    pub(crate) fn enabled(&self) -> bool {
        self.redirects || !self.headers.is_empty() || self.sensitive()
    }

    pub(crate) fn sensitive(&self) -> bool {
        self.authorization || self.origin.is_some() || !self.cookies.is_empty()
    }

    pub(crate) fn bind(
        &self,
        parts: &hyper::http::request::Parts,
        stage: &Staged,
        grants: &mut Grants,
    ) -> Result<()> {
        let headers = &parts.headers;
        if self.authorization {
            let value = single(headers, "authorization", 8192)?.map(str::to_owned);
            stage.borrow_mut().private = true;
            grants.grant_sync("voyd.web.authorization.get", move |_| {
                Ok(match &value {
                    Some(value) => json!({"$variant":"Some","value":value}),
                    None => json!({"$variant":"None"}),
                })
            })?;
        }
        if let Some(origin) = &self.origin {
            let method = parts.method.as_str();
            let get = method == "GET";
            let safe = get || method == "HEAD";
            let protected = protected_request(parts, origin)?;
            let fields = stage.clone();
            grants.grant_sync("voyd.web.protection.check_write", move |_| {
                fields.borrow_mut().private = true;
                Ok(outcome(protected.then_some(()).ok_or("Denied")))
            })?;
            if !self.credentials.is_empty() {
                let raw = single(headers, COOKIE.as_str(), 16384)?
                    .unwrap_or("")
                    .to_owned();
                let names = self.credentials.clone();
                let fields = stage.clone();
                grants.grant_sync("voyd.web.credentials.get", move |args| {
                    fields.borrow_mut().private = true;
                    let name = string(&args, 0)?;
                    if !names.contains(name) || !(safe || protected) {
                        return Ok(outcome(Err("Denied")));
                    }
                    let value = match parse_cookie(&raw, name) {
                        Ok(Some("")) | Err(_) => return Ok(outcome(Err("Denied"))),
                        Ok(Some(value)) => json!({"$variant":"Some","value":value}),
                        Ok(None) => json!({"$variant":"None"}),
                    };
                    Ok(json!({"$variant":"Ok","value":value}))
                })?;
                for op in [
                    "voyd.web.credentials.check",
                    "voyd.web.credentials.set",
                    "voyd.web.credentials.clear",
                ] {
                    let names = self.credentials.clone();
                    let fields = stage.clone();
                    grants.grant_sync(op, move |args| {
                        let mut fields = fields.borrow_mut();
                        fields.private = true;
                        let name = string(&args, 0)?;
                        if !names.contains(name)
                            || !(protected || get && fields.verified_navigation)
                        {
                            return Ok(outcome(Err("Denied")));
                        }
                        let result = match op {
                            "voyd.web.credentials.check" => Ok(()),
                            "voyd.web.credentials.set" => {
                                let age = args
                                    .get(2)
                                    .and_then(Value::as_i64)
                                    .and_then(|n| i32::try_from(n).ok())
                                    .context("Expected a cookie lifetime")?;
                                if age > 0 {
                                    fields.credential(name, string(&args, 1)?, age)
                                } else {
                                    Err("InvalidValue")
                                }
                            }
                            _ => fields.credential(name, "", 0),
                        };
                        Ok(outcome(result))
                    })?;
                }
            }
        }
        if !self.cookies.is_empty() {
            let raw = single(headers, COOKIE.as_str(), 16384)?
                .unwrap_or("")
                .to_owned();
            let permitted = self.cookies.clone();
            grants.grant_sync("voyd.web.cookies.get", move |args| {
                let name = string(&args, 0)?;
                Ok(match read_cookie(&raw, name, &permitted) {
                    Some(value) => json!({"$variant":"Some","value":value}),
                    None => json!({"$variant":"None"}),
                })
            })?;
            for (op, remove) in [
                ("voyd.web.cookies.set", false),
                ("voyd.web.cookies.remove", true),
            ] {
                let stage = stage.clone();
                let names = self.cookies.clone();
                grants.grant_sync(op, move |args| {
                    let name = string(&args, 0)?;
                    let value = if remove { "" } else { string(&args, 1)? };
                    let opts = args.last().context("Missing cookie options")?;
                    let result = cookie(name, value, opts, remove, &names)
                        .and_then(|line| stage.borrow_mut().put(SET_COOKIE, &line, true));
                    Ok(outcome(result))
                })?;
            }
        }
        if !self.headers.is_empty() {
            for (op, append) in [
                ("voyd.web.headers.set", false),
                ("voyd.web.headers.append", true),
            ] {
                let stage = stage.clone();
                let names = self.headers.clone();
                grants.grant_sync(op, move |args| {
                    let name = string(&args, 0)?;
                    let value = string(&args, 1)?;
                    let result = if !field_name(name) {
                        Err("InvalidName")
                    } else if !names.contains(&name.to_ascii_lowercase()) {
                        Err("Denied")
                    } else {
                        stage.borrow_mut().put(
                            HeaderName::from_bytes(name.as_bytes())?,
                            value,
                            append,
                        )
                    };
                    Ok(outcome(result))
                })?;
            }
        }
        if self.redirects {
            let stage = stage.clone();
            grants.grant_sync("voyd.web.redirect", move |args| {
                let status = args
                    .get(1)
                    .and_then(|n| u16::try_from(n.as_u64()?).ok())
                    .context("Invalid redirect status")?;
                stage.borrow_mut().redirect(string(&args, 0)?, status)?;
                Ok(Value::Null)
            })?;
        }
        Ok(())
    }
}

fn cookie_name(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn field_name(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    (1..=128).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphabetic()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !matches!(
            lower.as_str(),
            "connection"
                | "keep-alive"
                | "transfer-encoding"
                | "te"
                | "trailer"
                | "upgrade"
                | "host"
                | "content-length"
                | "content-type"
                | "content-encoding"
                | "set-cookie"
                | "set-cookie2"
                | "cookie"
                | "cookie2"
                | "location"
                | "refresh"
                | "authorization"
                | "x-content-type-options"
                | "cache-control"
                | "referrer-policy"
                | "x-sendfile"
        )
        && !["proxy-", "access-control-", "sec-", "x-accel-"]
            .iter()
            .any(|s| lower.starts_with(s))
}

pub(crate) fn single<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max: usize,
) -> Result<Option<&'a str>> {
    let mut values = headers.get_all(name).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    let invalid = || bad("Invalid request headers");
    if values.next().is_some() || value.len() > max {
        return Err(invalid());
    }
    let text = value.to_str().map_err(|_| invalid())?;
    if text.contains('\t') {
        return Err(invalid());
    }
    Ok(Some(text))
}

pub(crate) fn string(args: &[Value], index: usize) -> Result<&str> {
    args.get(index)
        .and_then(Value::as_str)
        .context("Expected web argument")
}

fn cookie_octets(text: &str) -> bool {
    text.bytes()
        .all(|c| matches!(c, 0x21 | 0x23..=0x2b | 0x2d..=0x3a | 0x3c..=0x5b | 0x5d..=0x7e))
}

fn read_cookie<'a>(raw: &'a str, name: &str, allowed: &HashSet<String>) -> Option<&'a str> {
    if !allowed.contains(name) {
        return None;
    }
    parse_cookie(raw, name).ok().flatten()
}

fn parse_cookie<'a>(raw: &'a str, name: &str) -> WebResult<Option<&'a str>> {
    let mut matches = raw.split(';').filter_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        (key == name).then_some(value)
    });
    match matches.next() {
        Some(value) if matches.next().is_some() || !cookie_octets(value) => Err("Denied"),
        value => Ok(value),
    }
}

fn cookie(
    name: &str,
    value: &str,
    options: &Value,
    remove: bool,
    allowed: &HashSet<String>,
) -> WebResult<String> {
    if !cookie_name(name) {
        return Err("InvalidName");
    }
    if !allowed.contains(name) {
        return Err("Denied");
    }

    #[derive(Deserialize)]
    struct CookieOptions<'a> {
        path: &'a str,
        secure: bool,
        http_only: bool,
        same_site: &'a str,
        max_age: Option<i32>,
    }
    let opts = CookieOptions::deserialize(options).map_err(|_| "InvalidValue")?;
    let lower = name.to_ascii_lowercase();
    if !cookie_octets(value)
        || (!opts.secure
            && ["__host-", "__secure-", "__http-"]
                .iter()
                .any(|p| lower.starts_with(p)))
        || (lower.starts_with("__host-") && opts.path != "/")
        || ((lower.starts_with("__http-") || lower.starts_with("__host-http-")) && !opts.http_only)
        || !opts.path.starts_with('/')
        || !opts
            .path
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b';' | b'\\'))
        || !(matches!(opts.same_site, "Strict" | "Lax") || opts.same_site == "None" && opts.secure)
        || opts.max_age.is_some_and(|n| n < 0)
    {
        return Err("InvalidValue");
    }
    let mut line = format!("{name}={value}; Path={}", opts.path);
    if opts.secure {
        line.push_str("; Secure");
    }
    if opts.http_only {
        line.push_str("; HttpOnly");
    }
    line.push_str(&format!("; SameSite={}", opts.same_site));
    if let Some(max_age) = if remove { Some(0) } else { opts.max_age } {
        line.push_str(&format!("; Max-Age={max_age}"));
    }
    Ok(line)
}

impl Fields {
    fn put(&mut self, name: HeaderName, text: &str, append: bool) -> WebResult<()> {
        if !text.bytes().all(|c| (0x20..=0x7e).contains(&c)) {
            return Err("InvalidValue");
        }
        if text.len() > 4096 {
            return Err("LimitExceeded");
        }
        let mut count = 1;
        let mut size = name.as_str().len() + text.len() + 4;
        for (field, value) in &self.values {
            if append || field != name {
                count += 1;
                size += field.as_str().len() + value.len() + 4;
            }
        }
        if count > 64 || size > 16384 {
            return Err("LimitExceeded");
        }
        let mut value = HeaderValue::from_str(text).map_err(|_| "InvalidValue")?;
        value.set_sensitive(name == SET_COOKIE);
        if append {
            self.values.append(name, value);
        } else {
            self.values.insert(name, value);
        }
        Ok(())
    }

    pub(crate) fn redirect(&mut self, path: &str, status: u16) -> Result<()> {
        ensure!(
            matches!(status, 301 | 302 | 303 | 307 | 308)
                && path.len() <= 2048
                && path.starts_with('/')
                && !path.starts_with("//")
                && path.bytes().all(|c| c.is_ascii_graphic() && c != b'\\'),
            "Expected a local redirect"
        );
        ensure!(self.redirect.is_none(), "Redirect already selected");
        self.put(LOCATION, path, false)
            .map_err(anyhow::Error::msg)?;
        self.redirect = Some(status);
        Ok(())
    }

    fn credential(&mut self, name: &str, value: &str, age: i32) -> WebResult<()> {
        if !cookie_octets(value) || age < 0 || value.is_empty() != (age == 0) {
            return Err("InvalidValue");
        }
        let field =
            format!("{name}={value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={age}");
        self.put(SET_COOKIE, &field, true)?;
        self.credential_fields.insert(field);
        Ok(())
    }

    pub(crate) fn apply(mut self, reply: &mut Reply) -> Result<()> {
        if let Some(status) = self.redirect {
            ensure!(reply.status == status, "Unexpected status for redirect");
        }
        if reply.status >= 400 && !self.credential_fields.is_empty() {
            let keep = self
                .values
                .get_all(SET_COOKIE)
                .iter()
                .filter(|v| {
                    v.to_str()
                        .is_ok_and(|v| !self.credential_fields.contains(v))
                })
                .cloned()
                .collect::<Vec<_>>();
            self.values.remove(SET_COOKIE);
            for value in keep {
                self.values.append(SET_COOKIE, value);
            }
        }
        if self.private {
            self.values
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
            self.values
                .insert("referrer-policy", HeaderValue::from_static("no-referrer"));
        }
        reply.headers = self.values;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_rejects_sensitive_names_and_configuration_typos() {
        for name in [
            "Set-Cookie",
            "LOCATION",
            "cache-control",
            "X-Sendfile",
            "x-accel-redirect",
            "Proxy-Authorization",
            "access-control-allow-origin",
            "transfer-encoding",
            "foo_bar",
        ] {
            let policy: WebPolicy = serde_json::from_value(json!({"headers":[name]})).unwrap();
            assert!(policy.validate().is_err(), "{name}");
        }
        for name in ["x; y", ""] {
            let policy: WebPolicy = serde_json::from_value(json!({"cookies":[name]})).unwrap();
            assert!(policy.validate().is_err(), "{name}");
        }
        assert!(serde_json::from_value::<WebPolicy>(json!({"redirect":true})).is_err());
        assert!(serde_json::from_value::<WebPolicy>(json!({"cookies":"*"})).is_err());
        for names in [
            json!({"headers":["X-Foo","x-foo"]}),
            json!({"cookies":["x","x"]}),
        ] {
            assert!(
                serde_json::from_value::<WebPolicy>(names)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }

    #[test]
    fn cookie_access_checks_case_ambiguity_and_attribute_injection() {
        let names = HashSet::from(["theme".into()]);
        let raw = "theme=dark; __Host-voyd-session=secret";
        assert_eq!(read_cookie(raw, "theme", &names), Some("dark"));
        assert_eq!(read_cookie(raw, "__Host-voyd-session", &names), None);
        assert_eq!(read_cookie("Theme=dark", "Theme", &names), None);
        assert_eq!(read_cookie("theme=1; theme=2", "theme", &names), None);
        let options = json!({"path":"/","secure":true,"http_only":true,"same_site":"Lax"});
        assert_eq!(
            cookie("theme", "", &options, true, &names).unwrap(),
            "theme=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"
        );
        assert_eq!(cookie("other", "x", &options, false, &names), Err("Denied"));
        assert_eq!(
            cookie("theme", "x;foo=1", &options, false, &names),
            Err("InvalidValue")
        );
        for (field, value) in [
            ("path", json!("/; Domain=example.org")),
            ("max_age", json!(-1)),
            ("same_site", json!("Lax\r\nSet-Cookie: another=1")),
        ] {
            let mut invalid = options.clone();
            invalid[field] = value;
            assert_eq!(
                cookie("theme", "x", &invalid, false, &names),
                Err("InvalidValue")
            );
        }
        let options = json!({"path":"/","secure":false,"http_only":false,"same_site":"None"});
        assert_eq!(
            cookie("theme", "", &options, false, &names),
            Err("InvalidValue")
        );
    }

    #[test]
    fn prefixed_cookie_rules_and_private_grants_are_independent() {
        let good = json!({"origin":"https://app.test", "credentialCookies":["__Host-session"], "authorization":true, "cookies":["__Host-theme","__Secure-foo"]});
        serde_json::from_value::<WebPolicy>(good)
            .unwrap()
            .validate()
            .unwrap();
        for invalid in [
            json!({"credentialCookies":["__Host-session"]}),
            json!({"navigationCookies":["__Host-flow"]}),
            json!({"origin":"https://app.test","navigationCookies":["ordinary"]}),
            json!({"origin":"https://app.test","navigationCookies":["__Host-flow"],"cookies":["__Host-flow"]}),
            json!({"origin":"https://app.test","navigationCookies":["__Host-flow"],"credentialCookies":["__Host-flow"]}),
            json!({"origin":"http://remote.test"}),
            json!({"origin":"https://app.test/path"}),
            json!({"origin":"https://app.test","cookies":["a"],"credentialCookies":["a"]}),
        ] {
            assert!(
                serde_json::from_value::<WebPolicy>(invalid)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        let names: HashSet<String> =
            HashSet::from(["__Host-a".into(), "__Secure-b".into(), "__Http-c".into()]);
        let mut options = json!({"secure":false,"http_only":false,"same_site":"Lax","path":"/"});
        for name in &names {
            assert_eq!(
                cookie(name, "x", &options, false, &names),
                Err("InvalidValue")
            );
        }
        options["secure"] = json!(true);
        assert!(cookie("__Host-a", "x", &options, false, &names).is_ok());
        assert_eq!(
            cookie("__Http-c", "x", &options, false, &names),
            Err("InvalidValue")
        );
        options["path"] = json!("/some");
        assert_eq!(
            cookie("__Host-a", "x", &options, false, &names),
            Err("InvalidValue")
        );
        assert!(cookie("__Secure-b", "x", &options, false, &names).is_ok());
    }

    #[test]
    fn repeated_and_replaced_headers_are_bounded_even_on_empty_replies() -> Result<()> {
        let mut fields = Fields::default();
        let name = HeaderName::from_static("x-tags");
        assert_eq!(
            fields.put(name.clone(), "a\r\nX: b", false),
            Err("InvalidValue")
        );
        assert_eq!(
            fields.put(name.clone(), &"a".repeat(4097), false),
            Err("LimitExceeded")
        );
        for _ in 0..64 {
            fields.put(name.clone(), "old", true).unwrap();
        }
        assert_eq!(fields.put(name.clone(), "over", true), Err("LimitExceeded"));
        fields.put(name.clone(), "new", false).unwrap();
        fields.put(name.clone(), "latest", true).unwrap();
        fields.credential("a", "one", 10).unwrap();
        fields.credential("b", "two", 10).unwrap();
        let mut reply = Reply::text("", 204);
        fields.apply(&mut reply)?;
        let reply = reply.http(false);
        assert_eq!(reply.headers().get_all(name).iter().count(), 2);
        assert_eq!(reply.headers().get_all(SET_COOKIE).iter().count(), 2);
        Ok(())
    }

    #[test]
    fn redirects_require_safe_local_destinations_and_matching_status() -> Result<()> {
        let mut fields = Fields::default();
        for path in [
            "https://evil.test",
            "//evil.test",
            "/\\evil.test",
            "/\t/evil",
            "/x\r\nX: y",
        ] {
            assert!(fields.redirect(path, 303).is_err());
        }
        assert!(fields.redirect("/", 200).is_err());
        fields.redirect("/p?x=1", 303)?;
        assert!(fields.redirect("/again", 303).is_err());
        assert!(fields.apply(&mut Reply::text("", 200)).is_err());
        Ok(())
    }
}
