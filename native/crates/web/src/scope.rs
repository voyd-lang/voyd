//! Each matched route owns its grants and response fields until encoding succeeds.
//! Dropping the request discards its fields and cancels any host-owned work.
use crate::{
    Options, auth, fields,
    path::{Pattern, Target},
    response::Reply,
};
use anyhow::{Result, ensure};
use hyper::http::request::Parts;
use std::collections::HashMap;
use tokio_util::sync::CancellationToken;
use voyd_runtime::Grants;

/// The host sees the matched route and decoded parameters without exposing
/// credentials through the application request parameter.
pub struct RequestInfo<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub route: &'a str,
    pub params: HashMap<&'a str, &'a str>,
    pub signal: CancellationToken,
}

pub type RequestGrants = Box<dyn Fn(RequestInfo<'_>, &mut Grants) -> Result<()>>;

pub struct Scope {
    signal: Option<CancellationToken>,
    fields: Option<fields::Staged>,
}

pub fn bind(
    options: &Options,
    permissions: &fields::Permissions,
    parts: &Parts,
    target: &Target<'_>,
    pattern: &Pattern,
) -> Result<(Scope, Grants)> {
    let mut grants = options.request.for_request();
    let mut scope = Scope {
        signal: None,
        fields: None,
    };
    let metadata = permissions.enabled() || options.auth.is_some();
    if !metadata && options.request_grants.is_none() {
        return Ok((scope, grants));
    }
    let signal = grants.cancellation();
    scope.signal = Some(signal.clone());
    scope.check()?;
    if let Some(bind) = &options.request_grants {
        let params = pattern
            .positions
            .iter()
            .map(|(key, index)| (key.as_str(), target.segments[*index].as_ref()))
            .collect();
        bind(
            RequestInfo {
                method: parts.method.as_str(),
                path: parts.uri.path(),
                route: &pattern.source,
                params,
                signal,
            },
            &mut grants,
        )?;
        scope.check()?;
    }
    if metadata {
        let fields = fields::Staged::default();
        permissions.bind(&parts.headers, &fields, &mut grants)?;
        if let Some(service) = &options.auth {
            auth::bind(service, parts, &fields, &mut grants)?;
        }
        scope.fields = Some(fields);
    }
    Ok((scope, grants))
}

impl Scope {
    fn check(&self) -> Result<()> {
        ensure!(
            !self
                .signal
                .as_ref()
                .is_some_and(CancellationToken::is_cancelled),
            "Cancelled HTTP request"
        );
        Ok(())
    }

    pub fn finish(self, mut reply: Reply) -> Result<Reply> {
        self.check()?;
        if let Some(fields) = &self.fields {
            fields.take().apply(&mut reply)?;
        }
        Ok(reply)
    }
}

impl Drop for Scope {
    fn drop(&mut self) {
        if let Some(signal) = &self.signal {
            signal.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, rc::Rc};

    #[test]
    fn only_matched_requests_receive_live_independent_grants() -> Result<()> {
        let signals = Rc::new(RefCell::new(Vec::new()));
        let issued = signals.clone();
        let mut options = Options {
            request_grants: Some(Box::new(move |info, grants| {
                assert!(grants.request_scope);
                assert_eq!(info.method, "GET");
                assert_eq!(info.route, "/users/:name");
                assert_eq!(info.path, "/users/a%20b");
                assert_eq!(info.params["name"], "a b");
                issued.borrow_mut().push(info.signal);
                grants.grant_sync("test.op", |_| Ok(serde_json::Value::Null))
            })),
            ..Options::default()
        };
        let parent = options.request.cancellation();
        let (parts, _) = hyper::Request::get("/users/a%20b?private=1")
            .body(())?
            .into_parts();
        let target = Target::parse(&parts.uri)?;
        let pattern = Pattern::new("/users/:name")?;
        let permissions = options.web.permissions()?;
        let create = || {
            let (scope, grants) = bind(&options, &permissions, &parts, &target, &pattern)?;
            assert!(grants.has("test.op"));
            Ok::<_, anyhow::Error>(scope)
        };
        let first = create()?;
        let second = create()?;
        assert!(!options.request.has("test.op"));
        drop(first);
        assert!(signals.borrow()[0].is_cancelled());
        assert!(!signals.borrow()[1].is_cancelled());
        second.finish(Reply::text("", 204))?;
        assert!(signals.borrow()[1].is_cancelled());
        assert!(!parent.is_cancelled());
        let third = create()?;
        parent.cancel();
        assert!(signals.borrow()[2].is_cancelled());
        assert!(third.finish(Reply::text("", 200)).is_err());
        Ok(())
    }
}
