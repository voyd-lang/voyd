use crate::{
    Options,
    fields::Permissions,
    path::{self, Pattern, Target},
    request::{Arguments, Request},
    response::{self, Output, Reply, bad},
    schema::Document,
};
use anyhow::{Context, Result, ensure};
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Method, body::Incoming};
use serde_json::json;
use voyd_abi::Site;
use voyd_runtime::{Closure, Machine, Runtime};

pub struct Router<V> {
    pub prefix: String,
    pub api: Document,
    permissions: Permissions,
    resources: Vec<Resource<V>>,
}
struct Resource<V> {
    pattern: Pattern,
    handlers: Vec<(&'static str, Handler<V>)>,
}
enum Handler<V> {
    Asset(Reply),
    Application(Route<V>),
}
struct Route<V> {
    callback: V,
    input: Request,
    output: Output,
}

impl<V> Router<V> {
    pub fn new(permissions: Permissions) -> Self {
        Self {
            prefix: "/".into(),
            api: Document::default(),
            permissions,
            resources: vec![],
        }
    }
    pub fn register<M: Machine<Callback = V>>(
        &mut self,
        runtime: &Runtime<M>,
        site: &Site,
        method: &'static str,
        suffix: &str,
        callback: Closure<M::Handle>,
    ) -> Result<()> {
        let meta = runtime.metadata();
        let full = path::join(&self.prefix, suffix)?;
        let index = self.resource(method, &full)?;
        let pattern = &self.resources[index].pattern;
        let sig = meta.function(callback.target)?;
        let args = sig
            .params
            .get(callback.count..)
            .context("Invalid closure capture count")?;
        ensure!(args.len() <= 1, "Expected at most one request parameter");
        let (result, parameters) = site.types.split_last().context("Missing route types")?;
        ensure!(
            args.len() == parameters.len()
                && args
                    .iter()
                    .zip(parameters)
                    .all(|(id, shape)| meta.canonical(shape) == id)
                && meta.canonical(result) == sig.result,
            "Unexpected request or response metadata for {full}"
        );
        let mut op = json!({});
        let input = Request::prepare(
            meta,
            parameters.first().map(String::as_str),
            pattern,
            method,
            &mut self.api,
            &mut op,
        )?;
        let output = Output::prepare(meta, result, &mut self.api, &mut op)?;
        op["x-voyd-effects"] = json!(sig.effects);
        self.api.json["paths"][&pattern.openapi][method.to_ascii_lowercase()] = op;
        let callback = runtime.turn(|m| m.bind(callback, input.shape.as_deref(), result))?;
        let route = Route {
            callback,
            input,
            output,
        };
        self.resources[index]
            .handlers
            .push((method, Handler::Application(route)));
        Ok(())
    }
    fn resource(&mut self, method: &str, path: &str) -> Result<usize> {
        let pattern = Pattern::new(path)?;
        if let Some(i) = self
            .resources
            .iter()
            .position(|r| r.pattern.key == pattern.key)
        {
            let old = &self.resources[i];
            ensure!(
                !old.handlers.iter().any(|(m, _)| *m == method),
                "Duplicate {method} route {path}"
            );
            ensure!(
                old.pattern.positions == pattern.positions,
                "Conflicting parameter names for {path}"
            );
            return Ok(i);
        }
        self.resources.push(Resource {
            pattern,
            handlers: vec![],
        });
        Ok(self.resources.len() - 1)
    }
    fn asset(&mut self, path: &str, data: Reply) -> Result<()> {
        let index = self.resource("GET", path)?;
        self.resources[index]
            .handlers
            .push(("GET", Handler::Asset(data)));
        Ok(())
    }
    pub fn finish(&mut self, options: &Options) -> Result<()> {
        if options.auth.is_some() || self.permissions.enabled() {
            for (_, handler) in self.resources.iter().flat_map(|r| &r.handlers) {
                if let Handler::Application(route) = handler {
                    route.input.check_credentials()?;
                }
            }
        }
        if options.expose_openapi {
            self.asset("/openapi.json", Reply::json(&self.api.json, 200)?)?;
        }
        if let Some(script) = &options.client {
            self.asset(
                "/__voyd/client.js",
                Reply::new(script.clone(), "text/javascript; charset=utf-8", 200),
            )?;
        }
        // A literal resource wins even if its method does not match.
        self.resources.sort_by_key(|r| r.pattern.positions.len());
        Ok(())
    }
    pub async fn handle<M: Machine<Callback = V>>(
        &self,
        runtime: &Runtime<M>,
        options: &Options,
        req: hyper::Request<Incoming>,
    ) -> hyper::Response<Full<Bytes>> {
        let head = req.method() == Method::HEAD;
        self.dispatch(runtime, options, req)
            .await
            .unwrap_or_else(|err| response::failure(err, options.auth.is_some()))
            .http(head)
    }
    async fn dispatch<M: Machine<Callback = V>>(
        &self,
        runtime: &Runtime<M>,
        options: &Options,
        req: hyper::Request<Incoming>,
    ) -> Result<Reply> {
        let (parts, body) = req.into_parts();
        let target = Target::parse(&parts.uri).map_err(|_| bad("Invalid request target"))?;
        let method = if parts.method == Method::HEAD {
            "GET"
        } else {
            parts.method.as_str()
        };
        let Some(resource) = self
            .resources
            .iter()
            .find(|r| r.pattern.matches(&target.segments))
        else {
            return Ok(Reply::text("Not found", 404));
        };
        let Some((_, handler)) = resource.handlers.iter().find(|(name, _)| *name == method) else {
            let mut allowed = resource
                .handlers
                .iter()
                .map(|(name, _)| *name)
                .collect::<Vec<_>>();
            if allowed.contains(&"GET") {
                allowed.push("HEAD")
            }
            return Ok(Reply {
                allow: Some(allowed.join(", ")),
                ..Reply::text("Method not allowed", 405)
            });
        };
        let (scope, grants) = crate::scope::bind(
            options,
            &self.permissions,
            &parts,
            &target,
            &resource.pattern,
        )?;
        let route = match handler {
            Handler::Asset(reply) => return scope.finish(reply.clone()),
            Handler::Application(route) => route,
        };
        let args = route
            .input
            .decode(
                &target,
                &parts.headers,
                body,
                options.max_body_bytes,
                M::scalar_layout(&route.callback),
            )
            .await?;
        let execution = runtime.scoped(&grants);
        let result = match args {
            Arguments::Scalars(input) => {
                runtime
                    .request_scalars(&route.callback, &input, grants)
                    .await?
            }
            Arguments::Values(values) => runtime.request(&route.callback, &values, grants).await?,
        };
        let reply = execution.turn(|m| route.output.encode(m, result, options.client.is_some()))?;
        scope.finish(reply)
    }
}
