//! Explicit, per-run capabilities. Host callbacks operate on checked wire
//! values. A reply can be published exactly once because a Future is owned
//! by one suspended computation.
use anyhow::{Context, Result, ensure};
use futures::future::LocalBoxFuture;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{self, Write},
    rc::Rc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use voyd_abi::{Metadata, Operation, adapter::Port, data};

#[derive(serde::Deserialize)]
struct StandardOperation {
    mode: String,
    #[serde(flatten)]
    port: Port,
}

#[derive(serde::Deserialize)]
struct Standard {
    operations: Vec<StandardOperation>,
    services: Vec<StandardOperation>,
    client_only: Vec<String>,
    grants: Vec<StandardGrant>,
}

mod standard;
pub use standard::StandardGrant;

// Generated from the SDK's typed operations and CLI grant declarations.
static STANDARD: std::sync::LazyLock<Standard> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("standard.generated.json"))
        .expect("Invalid generated operations")
});

pub(crate) fn client_only(id: &str) -> bool {
    STANDARD.client_only.iter().any(|blocked| blocked == id)
}

pub fn standard_grant(name: &str) -> Option<&'static StandardGrant> {
    STANDARD
        .grants
        .iter()
        .find(|grant| grant.names.iter().any(|alias| alias == name))
}

pub enum Action {
    Resume(Value),
    End(Value),
    Exit(i32),
}

type Handler = Rc<dyn Fn(Vec<Value>) -> Response>;
pub(crate) enum Response {
    Now(Result<Action>),
    Later(LocalBoxFuture<'static, Result<Action>>),
}

#[derive(Clone, Default)]
pub struct Grants {
    handlers: Rc<HashMap<String, Handler>>,
    pub(crate) cancellation: Option<CancellationToken>,
    pub adapters: crate::Adapters,
    pub max_tasks: Option<usize>,
    pub max_output_bytes: Option<usize>,
    pub request_scope: bool,
    pub delegated: bool,
}
impl Grants {
    /// Share configured providers, while isolating a request's added grants
    /// and cancellation from the server and its other requests.
    pub fn for_request(&self) -> Self {
        Self {
            request_scope: true,
            adapters: self.adapters.scoped(true),
            cancellation: self
                .cancellation
                .as_ref()
                .map(CancellationToken::child_token),
            ..self.clone()
        }
    }

    /// Signal cooperative cancellation without dropping the runtime future.
    /// Each run gets a child token so a guest exit cannot cancel another run.
    pub fn cancellation(&mut self) -> CancellationToken {
        self.cancellation.get_or_insert_default().clone()
    }

    /// A synchronous operation does not yield a scheduling turn.
    pub fn grant_sync(
        &mut self,
        id: &str,
        handler: impl Fn(Vec<Value>) -> Result<Value> + 'static,
    ) -> Result<()> {
        self.install(
            id,
            Rc::new(move |args| Response::Now(handler(args).map(Action::Resume))),
        )
    }

    pub fn grant<F, Fut>(&mut self, id: &str, handler: F) -> Result<()>
    where
        F: Fn(Vec<Value>) -> Fut + 'static,
        Fut: Future<Output = Result<Value>> + 'static,
    {
        self.control(id, move |args| {
            let response = handler(args);
            async move { Ok(Action::Resume(response.await?)) }
        })
    }

    pub fn control<F, Fut>(&mut self, id: &str, handler: F) -> Result<()>
    where
        F: Fn(Vec<Value>) -> Fut + 'static,
        Fut: Future<Output = Result<Action>> + 'static,
    {
        self.install(
            id,
            Rc::new(move |args| Response::Later(Box::pin(handler(args)))),
        )
    }

    fn install(&mut self, id: &str, handler: Handler) -> Result<()> {
        ensure!(
            !self.handlers.contains_key(id),
            "Duplicate operation grant {id}"
        );
        Rc::make_mut(&mut self.handlers).insert(id.to_owned(), handler);
        Ok(())
    }

    pub(crate) fn grants_client_access(&self) -> bool {
        self.handlers.keys().any(|id| client_only(id))
    }

    pub fn has(&self, id: &str) -> bool {
        self.handlers.contains_key(id)
    }

    /// Only host-owned descriptors can imply a capability. An adapter's
    /// declaration cannot reassign a granted operation to another trait.
    pub(crate) fn covers(&self, effect: &str) -> bool {
        STANDARD
            .operations
            .iter()
            .any(|op| op.port.effect == effect && self.has(&op.port.id))
    }

    /// Share the implementation, without sharing the authority of its owner.
    pub fn grant_from(&mut self, source: &Grants, id: &str) -> Result<()> {
        let handler = source
            .handlers
            .get(id)
            .with_context(|| format!("Unknown host grant {id}"))?;
        self.install(id, handler.clone())
    }

    pub(crate) fn perform(
        &self,
        request_group: bool,
        meta: &Metadata,
        op: &Operation,
        args: Vec<Value>,
    ) -> Result<Response> {
        // An adapter can delegate to grants created before a request existed.
        // The executing group's restrictions apply to those grants too.
        let request = request_group || self.request_scope;
        let handler = self.handlers.get(&op.id).with_context(|| {
            let prefix = if request {
                "--request-grant"
            } else {
                "--grant"
            };
            let alias = standard_grant(&op.id)
                .filter(|grant| grant.id == op.id && (!request || grant.request))
                .and_then(|grant| {
                    let name = grant.names.first()?;
                    if grant.directory {
                        (!self.delegated).then(|| format!("{name}:<relative-directory>"))
                    } else {
                        Some(name.clone())
                    }
                });
            let hint = match alias {
                Some(name) if self.delegated => {
                    format!(". Delegate {name} to this function in --grants")
                }
                Some(name) => format!(". Use {prefix} {name}"),
                None => String::new(),
            };
            let scope = if request { "HTTP request" } else { "program" };
            format!(
                "No handler granted for {} ({}) in {scope}{hint}",
                op.label, op.id
            )
        })?;
        // Services use the same checked wire ABI, but never imply a startup
        // grant or allow one request to act on a host user's credentials.
        ensure!(
            !request || (!client_only(&op.id) && !client_only(&op.effect)),
            "Client-only operation unavailable in HTTP requests"
        );
        if let Some(expected) = STANDARD
            .operations
            .iter()
            .chain(&STANDARD.services)
            .find(|entry| entry.port.id == op.id)
        {
            ensure!(
                op.mode == expected.mode && Port::from_operation(meta, op)? == expected.port,
                "Operation contract mismatch for {}",
                op.id
            );
        }
        Ok(handler(args))
    }

    pub fn time(&mut self) -> Result<()> {
        self.sleep()?;
        self.clock()
    }

    pub fn sleep(&mut self) -> Result<()> {
        self.grant("voyd.std.time.sleep", |args| async move {
            let [arg] = args.as_slice() else {
                anyhow::bail!("Expected one sleep duration")
            };
            let ms = data::i64_value(arg, "$")?;
            ensure!(
                (0..=9_007_199_254_740_991).contains(&ms),
                "Invalid sleep duration"
            );
            tokio::time::sleep(Duration::from_millis(ms as u64)).await;
            Ok(Value::Null)
        })
    }

    pub fn clock(&mut self) -> Result<()> {
        let epoch = Instant::now();
        self.grant_sync("voyd.std.time.monotonic_now", move |_| {
            Ok(json!(epoch.elapsed().as_millis().to_string()))
        })?;
        self.grant_sync("voyd.std.time.system_now", |_| {
            Ok(json!(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)?
                    .as_millis()
                    .to_string()
            ))
        })
    }

    pub fn output(&mut self) -> Result<()> {
        self.write_to(io::stdout())
    }

    pub fn write_to(&mut self, writer: impl Write + 'static) -> Result<()> {
        self.stream("voyd.std.output.write", writer)
    }

    pub fn stderr(&mut self) -> Result<()> {
        self.stream("voyd.std.stderr.write", io::stderr())
    }

    /// Ask the driver to unwind this run and report a typed status to its owner.
    pub fn exit(&mut self) -> Result<()> {
        self.install(
            "voyd.std.process.exit",
            Rc::new(|args| {
                let code = args
                    .first()
                    .and_then(Value::as_i64)
                    .and_then(|code| i32::try_from(code).ok())
                    .context("Expected an i32 exit code");
                Response::Now(code.map(Action::Exit))
            }),
        )
    }

    fn stream(&mut self, id: &str, writer: impl Write + 'static) -> Result<()> {
        let writer = std::cell::RefCell::new(writer);
        self.grant_sync(id, move |args| {
            let text = args
                .first()
                .and_then(Value::as_str)
                .context("Expected text")?;
            let mut out = writer.try_borrow_mut()?;
            out.write_all(text.as_bytes())?;
            out.flush()?;
            Ok(Value::Null)
        })
    }

    pub fn input(&mut self) -> Result<()> {
        // A pending stdin read must not keep a cancelled run alive. Use one
        // serial reader, independent from Tokio's joined blocking pool.
        let (send, receive) =
            std::sync::mpsc::channel::<oneshot::Sender<io::Result<Option<String>>>>();
        std::thread::Builder::new()
            .name("voyd-stdin".into())
            .spawn(move || {
                let mut lines = io::stdin().lines();
                for request in receive {
                    if !request.is_closed() {
                        let _ = request.send(lines.next().transpose());
                    }
                }
            })?;
        self.grant("voyd.std.input.read_line", move |_| {
            let (answer, reply) = oneshot::channel();
            let sent = send.send(answer);
            async move {
                ensure!(sent.is_ok(), "Input closed");
                Ok(match reply.await?? {
                    Some(line) => json!({"$variant":"Some","value":line}),
                    None => json!({"$variant":"None"}),
                })
            }
        })
    }
}

#[test]
fn copied_client_grants_cannot_use_host_credentials_in_a_request() -> Result<()> {
    let meta = Metadata::parse(
        br#"{"strings":[""],"types":{},"sites":[],"functions":{},"exports":{},"tests":[],"instrument":false}"#,
    )?;
    let mut op: Operation = serde_json::from_value(json!({
        "id":"voyd.auth.client.invoke", "effect":"voyd.auth.client", "label":"invoke",
        "mode":"tail", "params":["String","String"], "result":"String"
    }))?;
    let mut startup = Grants::default();
    startup.grant_sync(&op.id, |_| Ok(json!("host identity")))?;
    let args = || vec![json!("current"), json!("{}")];
    assert!(startup.perform(false, &meta, &op, args()).is_ok());
    let mut request = startup.clone();
    request.request_scope = true;
    assert!(request.perform(false, &meta, &op, args()).is_err());
    let mut delegated = startup.clone();
    delegated.delegated = true;
    assert!(
        delegated
            .perform(request.request_scope, &meta, &op, args())
            .is_err()
    );
    op.effect = "untrusted".into();
    assert!(startup.perform(false, &meta, &op, args()).is_err());
    Ok(())
}
