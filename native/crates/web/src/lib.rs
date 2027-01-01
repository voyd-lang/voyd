//! Native implementation of the web package's host primitives. A web
//! service lives for one application, registration is scoped to serve,
//! and each request gets its own runtime group.
mod auth;
mod fields;
mod generated;
mod json;
mod path;
mod request;
mod response;
mod router;
mod schema;
mod scope;
mod vx;
pub use fields::WebPolicy;
pub use scope::{RequestGrants, RequestInfo};
pub use voyd_auth::AuthService;
pub use vx::grant_vx_renderer;

use anyhow::{Context as _, Result, bail, ensure};
use bytes::Bytes;
use futures::{StreamExt, future::LocalBoxFuture, stream::FuturesUnordered};
use hyper::{server::conn::http1, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use router::Router;
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    convert::Infallible,
    net::SocketAddr,
    rc::Rc,
};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use voyd_abi::Site;
use voyd_runtime::{Context, Grants, Machine, Primitives, Runtime};

pub struct Options {
    pub host: String,
    pub port: Option<u16>,
    pub max_body_bytes: usize,
    pub expose_openapi: bool,
    pub client: Option<Bytes>,
    pub request: Grants,
    /// Adds grants to each matched request independently of startup grants.
    pub request_grants: Option<RequestGrants>,
    pub web: WebPolicy,
    pub auth: Option<AuthService>,
    pub listening: Box<dyn Fn(SocketAddr)>,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".into(),
            port: None,
            max_body_bytes: 1024 * 1024,
            expose_openapi: false,
            client: None,
            request: Grants::default(),
            request_grants: None,
            web: WebPolicy::default(),
            auth: None,
            listening: Box::new(|_| {}),
        }
    }
}

pub struct Web<M: Machine> {
    options: Options,
    registering: RefCell<Option<Router<M::Callback>>>,
    started: Cell<bool>,
    ready: Cell<Option<SocketAddr>>,
    stop: CancellationToken,
}

impl<M: Machine> Web<M> {
    pub fn new(options: Options) -> Rc<Self> {
        Rc::new(Self {
            options,
            registering: RefCell::new(None),
            started: Cell::new(false),
            ready: Cell::new(None),
            stop: CancellationToken::new(),
        })
    }
    pub fn stop(&self) {
        self.stop.cancel()
    }
    pub fn address(&self) -> Option<SocketAddr> {
        self.ready.get()
    }

    fn edit<T>(&self, change: impl FnOnce(&mut Router<M::Callback>) -> Result<T>) -> Result<T> {
        let mut active = self.registering.try_borrow_mut()?;
        change(
            active
                .as_mut()
                .context("Routes must be registered inside serve")?,
        )
    }
    async fn serve(&self, ctx: &Context<M>, token: &M::Handle) -> Result<()> {
        ensure!(
            !self.started.replace(true),
            "A web application may bind one listener"
        );
        let permissions = self.options.web.permissions()?;
        let (requested, register) = ctx
            .runtime
            .turn(|m| Ok((m.argument(token, 0, "i32")?, m.closure(token, 1)?)))?;
        let port = match self.options.port {
            Some(port) => port,
            None => requested
                .as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .context("Invalid port")?,
        };
        let registry = Router::new(permissions);
        self.registering.replace(Some(registry));
        let result = ctx.invoke(&register).await;
        let mut router = self.registering.take().context("Missing route registry")?;
        result?;
        router.finish(&self.options)?;
        let listener = TcpListener::bind((self.options.host.as_str(), port)).await?;
        let address = listener.local_addr()?;
        self.ready.set(Some(address));
        (self.options.listening)(address);
        self.listen(&ctx.runtime, listener, &router).await
    }

    async fn listen(
        &self,
        runtime: &Runtime<M>,
        listener: TcpListener,
        router: &Router<M::Callback>,
    ) -> Result<()> {
        // Each connection owns its request futures. On disconnect or
        // shutdown their pending Wasm continuations are cancelled on drop.
        let mut connections = FuturesUnordered::new();
        let mut http = http1::Builder::new();
        http.timer(TokioTimer::new())
            .header_read_timeout(std::time::Duration::from_secs(60));
        loop {
            tokio::select! {
                _=self.stop.cancelled()=>return Ok(()),
                Some(_)=connections.next(), if !connections.is_empty()=>{},
                accepted=listener.accept()=>{
                    let (stream,_)=accepted?;
                    stream.set_nodelay(true)?;
                    let service=service_fn(|req|async move {
                        Ok::<_,Infallible>(router.handle(runtime,&self.options,req).await)
                    });
                    connections.push(http.serve_connection(TokioIo::new(stream),service));
                }
            }
        }
    }
}
impl<M: Machine> Primitives<M> for Web<M> {
    fn handle<'a>(
        &'a self,
        ctx: &'a Context<M>,
        site: &'a Site,
        token: &'a M::Handle,
    ) -> LocalBoxFuture<'a, Result<Value>> {
        Box::pin(async move {
            if site.op == "web_serve" {
                self.serve(ctx, token).await?;
                return Ok(Value::Null);
            }
            let method = match site.op.as_str() {
                "web_get" => "GET",
                "web_put" => "PUT",
                "web_post" => "POST",
                "web_delete" => "DELETE",
                "web_patch" => "PATCH",
                "web_group" => "GROUP",
                other => bail!("No grant for Voyd primitive {other}"),
            };
            let (value, handler) = ctx
                .runtime
                .turn(|m| Ok((m.argument(token, 0, "String")?, m.closure(token, 1)?)))?;
            let suffix = value.as_str().context("Invalid route path")?;
            if method == "GROUP" {
                let parent = self.edit(|r| {
                    let prefix = path::join(&r.prefix, suffix)?;
                    path::Pattern::new(&prefix)?;
                    Ok(std::mem::replace(&mut r.prefix, prefix))
                })?;
                let result = ctx.invoke(&handler).await;
                self.edit(|r| {
                    r.prefix = parent;
                    Ok(())
                })?;
                result?;
            } else {
                self.edit(|r| r.register(&ctx.runtime, site, method, suffix, handler))?;
            }
            Ok(Value::Null)
        })
    }
}
