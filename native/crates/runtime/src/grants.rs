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
use voyd_abi::{Operation, data};

pub enum Action {
    Resume(Value),
    End(Value),
}

type Handler = Rc<dyn Fn(Vec<Value>) -> Response>;
pub(crate) enum Response {
    Now(Result<Action>),
    Later(LocalBoxFuture<'static, Result<Action>>),
}

#[derive(Clone, Default)]
pub struct Grants {
    handlers: Rc<HashMap<String, Handler>>,
    pub adapters: crate::Adapters,
}
impl Grants {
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

    pub(crate) fn perform(&self, op: &Operation, args: Vec<Value>) -> Result<Response> {
        let handler = self
            .handlers
            .get(&op.id)
            .with_context(|| format!("No handler granted for {} ({})", op.label, op.id))?;
        Ok(handler(args))
    }

    pub fn clock(&mut self) -> Result<()> {
        let epoch = Instant::now();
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
        })?;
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
        let writer = std::cell::RefCell::new(writer);
        self.grant_sync("voyd.std.output.write", move |args| {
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
