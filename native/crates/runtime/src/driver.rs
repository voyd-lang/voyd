use crate::grants::Response;
use crate::{
    Action, Adapters, Closure, Grants, Machine, Outcome, Reply,
    tasks::{Group, Task, drive_group},
};
use anyhow::{Context as _, Result, bail, ensure};
use futures::future::LocalBoxFuture;
use serde_json::Value;
use std::{cell::RefCell, rc::Rc};
use voyd_abi::{Metadata, Site};

/// A platform service such as HTTP registration, separate from the operation
/// grants available to application code. A request gets a fresh group with
/// no access to the listener or registration services.
pub trait Primitives<M: Machine>: 'static {
    fn handle<'a>(
        &'a self,
        ctx: &'a Context<M>,
        site: &'a Site,
        token: &'a M::Handle,
    ) -> LocalBoxFuture<'a, Result<Value>>;
}

/// Conversion errors at the caller boundary only. A bad answer from a
/// granted effect or invalid output must not be blamed on the caller.
#[derive(Debug)]
pub struct InvalidInput(voyd_abi::data::DataError);
impl std::fmt::Display for InvalidInput {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        self.0.fmt(f)
    }
}
impl std::error::Error for InvalidInput {}

/// Preserve the initiating failure and the order of subsequent panics.
#[derive(Debug)]
pub struct CleanupFailure {
    pub primary: anyhow::Error,
    pub suppressed: Vec<anyhow::Error>,
}

impl std::fmt::Display for CleanupFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:#}", self.primary)?;
        for failure in &self.suppressed {
            write!(f, "\nDuring finally: {failure:#}")?;
        }
        Ok(())
    }
}
impl std::error::Error for CleanupFailure {}

pub fn suppress(primary: anyhow::Error, next: anyhow::Error) -> anyhow::Error {
    let mut failure = primary
        .downcast::<CleanupFailure>()
        .unwrap_or_else(|primary| CleanupFailure {
            primary,
            suppressed: Vec::new(),
        });
    match next.downcast::<CleanupFailure>() {
        Ok(more) => {
            failure.suppressed.push(more.primary);
            failure.suppressed.extend(more.suppressed);
        }
        Err(error) => failure.suppressed.push(error),
    }
    failure.into()
}

fn remember(failure: &mut Option<anyhow::Error>, error: anyhow::Error) {
    *failure = Some(match failure.take() {
        Some(first) => suppress(first, error),
        None => error,
    });
}

/// An intentional program exit after draining the run's tasks and cleanup.
#[derive(Debug)]
pub struct VoydExit(pub i32);

impl std::fmt::Display for VoydExit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Voyd exited with status {}", self.0)
    }
}
impl std::error::Error for VoydExit {}

pub(crate) enum Exit<V> {
    Done(V),
    Ended(Result<Value, VoydExit>),
}
pub struct Runtime<M: Machine> {
    machine: Rc<RefCell<M>>,
    metadata: Rc<Metadata>,
    adapters: Adapters,
}
impl<M: Machine> Clone for Runtime<M> {
    fn clone(&self) -> Self {
        Self {
            machine: self.machine.clone(),
            metadata: self.metadata.clone(),
            adapters: self.adapters.clone(),
        }
    }
}
impl<M: Machine> Runtime<M> {
    pub fn new(machine: M) -> Self {
        Self {
            metadata: machine.metadata(),
            machine: Rc::new(RefCell::new(machine)),
            adapters: Adapters::default(),
        }
    }
    pub fn metadata(&self) -> &Metadata {
        &self.metadata
    }
    pub fn turn<T>(&self, f: impl FnOnce(&mut M) -> Result<T>) -> Result<T> {
        self.machine
            .try_borrow_mut()
            .context("Reentrant Voyd execution")?
            .with_adapters(&self.adapters, f)
    }

    pub fn scoped(&self, grants: &Grants) -> Self {
        Self {
            adapters: grants.adapters.scoped(grants.request_scope),
            ..self.clone()
        }
    }
    pub async fn run(
        &self,
        entry: &str,
        args: &[Value],
        grants: Grants,
        services: Option<Rc<dyn Primitives<M>>>,
    ) -> Result<Value> {
        ensure!(
            !grants
                .cancellation
                .as_ref()
                .is_some_and(|token| token.is_cancelled()),
            "Cancelled Voyd task"
        );
        let result = &self.metadata.entry(entry)?.result;
        let runtime = self.scoped(&grants);
        let first = runtime.turn(|m| m.start(entry, args))?;
        match runtime.complete(first, grants, services).await? {
            Exit::Done(value) => runtime.turn(|m| m.value(value, result)),
            Exit::Ended(value) => value.map_err(Into::into),
        }
    }

    pub async fn request(
        &self,
        handler: &M::Callback,
        args: &[Value],
        grants: Grants,
    ) -> Result<M::Handle> {
        self.request_with(handler, grants, |m| m.begin(handler, args))
            .await
    }

    pub async fn request_scalars(
        &self,
        handler: &M::Callback,
        input: &voyd_abi::scalar::Input,
        grants: Grants,
    ) -> Result<M::Handle> {
        self.request_with(handler, grants, |m| m.begin_scalars(handler, input))
            .await
    }

    async fn request_with(
        &self,
        handler: &M::Callback,
        mut grants: Grants,
        begin: impl FnOnce(&mut M) -> Result<Outcome<M::Handle>>,
    ) -> Result<M::Handle> {
        grants.request_scope = true;
        let runtime = self.scoped(&grants);
        let first = runtime.turn(begin).map_err(|err| {
            match err.downcast::<voyd_abi::data::DataError>() {
                Ok(input) => InvalidInput(input).into(),
                Err(e) => e,
            }
        })?;
        match runtime.complete(first, grants, None).await? {
            Exit::Done(v) => runtime.turn(|m| m.project(handler, v)),
            Exit::Ended(_) => bail!("Only a public entry can supply a host termination result"),
        }
    }

    async fn complete(
        &self,
        first: Outcome<M::Handle>,
        grants: Grants,
        services: Option<Rc<dyn Primitives<M>>>,
    ) -> Result<Exit<M::Handle>> {
        match first {
            Outcome::Done(value) => Ok(Exit::Done(value)),
            wait => drive_group(self.clone(), wait, grants, services).await,
        }
    }
}

pub struct Context<M: Machine> {
    pub runtime: Runtime<M>,
    pub(crate) group: Rc<Group<M>>,
    pub(crate) task: Rc<Task<M::Handle>>,
}
impl<M: Machine> Context<M> {
    /// A nested platform callback (e.g. a route group) stays in the
    /// invoking task. Do not create a separate group or inherit new grants.
    pub async fn invoke(&self, closure: &Closure<M::Handle>) -> Result<M::Handle> {
        let first = self.runtime.turn(|m| m.apply(closure, &[], None))?;
        self.drive(first).await
    }

    pub(crate) async fn drive(&self, mut step: Outcome<M::Handle>) -> Result<M::Handle> {
        let mut primary = None;
        loop {
            let (token, index, cleaning) = match step {
                Outcome::Done(v) => {
                    return match primary {
                        Some(error) => Err(error),
                        None => Ok(v),
                    };
                }
                Outcome::Waiting {
                    token,
                    site,
                    cleaning,
                    failure,
                } => {
                    if let Some(error) = failure {
                        remember(&mut primary, error);
                    }
                    (token, site, cleaning)
                }
            };
            let mut pending = Pending {
                runtime: &self.runtime,
                token: Some(&token),
            };
            let site = self.runtime.metadata.site(index)?;
            // Cancel only the platform wait. Dropping the entire driver
            // here would also discard cleanup and its next suspension.
            let cancel = &self.task.cancel;
            let reply = if cleaning {
                self.service(index, site, &token).await
            } else {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => Err(anyhow::anyhow!("Cancelled Voyd task")),
                    reply = self.service(index, site, &token) => reply,
                }
            };
            let reply = reply.with_context(|| format!("{} at {}", site.op, site.span));
            if cleaning && cancel.is_cancelled() {
                primary.get_or_insert_with(|| anyhow::anyhow!("Cancelled Voyd task"));
                self.runtime.turn(|m| m.cancel_after(&token))?;
            }
            let next = reply.and_then(|answer| {
                ensure!(cleaning || !cancel.is_cancelled(), "Cancelled Voyd task");
                self.runtime.turn(|m| m.resume(&token, index, answer))
            });
            pending.token = None;
            step = match next {
                Ok(next) => next,
                Err(error) => {
                    remember(&mut primary, error);
                    match self.runtime.turn(|m| m.abandon(&token)) {
                        Ok(next) => next,
                        Err(error) => return Err(suppress(primary.unwrap(), error)),
                    }
                }
            };
        }
    }

    async fn perform(
        &self,
        grants: &Grants,
        op: &voyd_abi::Operation,
        args: Vec<Value>,
    ) -> Result<Value> {
        if grants.has(&op.id) {
            if op.id == "voyd.std.output.write_bytes"
                && self.group.grants.max_output_bytes.is_some()
            {
                let bytes = args.first().context("Expected bytes")?;
                self.group
                    .output(voyd_abi::data::bytes(bytes, "$")?.len())?;
            }
            let text = match op.id.as_str() {
                "voyd.std.output.write" | "voyd.std.stderr.write" => args.first(),
                "voyd.std.log.write" => args.first().and_then(|entry| entry.get("message")),
                _ => None,
            };
            if let Some(text) = text {
                self.group
                    .output(text.as_str().context("Expected text")?.len())?;
            }
        }
        let action = match grants.perform(
            self.group.grants.request_scope,
            &self.runtime.metadata,
            op,
            args,
        )? {
            Response::Now(answer) => answer,
            Response::Later(pending) => {
                let answer = pending.await;
                self.group.delivery().await;
                answer
            }
        };
        Ok(match action? {
            Action::Resume(v) => v,
            Action::Exit(code) => {
                self.group.end(Err(VoydExit(code)));
                bail!("Host ended the run")
            }
            Action::End(v) => {
                self.group.end(Ok(v));
                bail!("Host ended the run")
            }
        })
    }

    /// The engine owns the invocation between steps. Only the declared
    /// ports of this function can reach its delegated operations.
    async fn drive_adapter(
        &self,
        method: &voyd_abi::Operation,
        delegated: &Grants,
        mut step: crate::AdapterStep<M>,
    ) -> Result<Reply<M::Handle>> {
        loop {
            match step {
                crate::AdapterStep::Done(value) => return Ok(Reply::Adapter(value)),
                crate::AdapterStep::Request { port, args, resume } => {
                    let operation = method
                        .ports
                        .get(port)
                        .context("Undeclared adapter operation")?;
                    ensure!(
                        method
                            .effects
                            .as_ref()
                            .is_some_and(|ids| ids.contains(&operation.effect)),
                        "Undeclared adapter capability"
                    );
                    let answer = self
                        .perform(delegated, operation, args)
                        .await
                        .with_context(|| format!("Delegated operation for {}", method.id))?;
                    step = self.runtime.turn(|machine| resume(machine, answer))?;
                }
            }
        }
    }

    async fn service(
        &self,
        index: usize,
        site: &Site,
        token: &M::Handle,
    ) -> Result<Reply<M::Handle>> {
        let response = match site.op.as_str() {
            "perform" => {
                let op = site.operation.as_ref().context("Missing operation")?;
                let args = self.runtime.turn(|m| m.arguments(token, op))?;
                self.perform(&self.group.grants, op, args).await?
            }
            "task_spawn" | "task_detach" => {
                return self.spawn(site.op == "task_detach", token).await;
            }
            "task_cancel" | "task_await" => {
                return self.observe(site.op == "task_cancel", token).await;
            }
            "task_yield" => {
                tokio::task::yield_now().await;
                Value::Null
            }
            "external" => {
                let f = self.runtime.metadata.external(index)?;
                let handler = self.runtime.adapters.asynchronous(f)?;
                let op = site
                    .operation
                    .as_ref()
                    .context("Missing adapter operation")?;
                let handler = match handler {
                    crate::adapters::Asynchronous::Host(h) => h,
                    crate::adapters::Asynchronous::Direct(binding, delegated) => {
                        let step = self
                            .runtime
                            .turn(|m| m.begin_adapter(binding, index, token))?;
                        return self.drive_adapter(op, delegated, step).await;
                    }
                };
                let args = self.runtime.turn(|m| m.arguments(token, op))?;
                let answer = handler(args).await;
                self.group.delivery().await;
                answer?
            }
            op => {
                let host = self
                    .group
                    .services
                    .as_ref()
                    .with_context(|| {
                        if op=="web_serve" {
                            "No grant for Voyd primitive web_serve. Use voyd serve or --serve on a standalone image.".to_owned()
                        }else{
                            format!("No grant for Voyd primitive {op}")
                        }
                    })?;
                host.handle(self, site, token).await?
            }
        };
        Ok(Reply::Data(response))
    }
}

// Dropping a connection, timeout or run drops its pending future. A trap
// after a resume may already have consumed the token. The machine checks.
struct Pending<'a, M: Machine> {
    runtime: &'a Runtime<M>,
    token: Option<&'a M::Handle>,
}
impl<M: Machine> Drop for Pending<'_, M> {
    fn drop(&mut self) {
        if let Some(t) = self.token
            && let Err(e) = self.runtime.turn(|m| m.cancel(t))
        {
            eprintln!("Voyd cancellation failed: {e:#}");
        }
    }
}
