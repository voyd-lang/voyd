//! Structured cooperative tasks. The run owns the future set, including
//! detached children. Dropping that set synchronously drops every pending
//! operation and releases the corresponding guest stacks.
use crate::{Context, Grants, Machine, Outcome, Primitives, Reply, Runtime, registry::Registry};
use anyhow::{Result, ensure};
use futures::{
    StreamExt,
    future::{LocalBoxFuture, poll_fn},
    stream::FuturesUnordered,
};
use serde_json::Value;
use std::{
    cell::{Cell, OnceCell, RefCell},
    collections::HashMap,
    pin::pin,
    rc::{Rc, Weak},
    sync::atomic::{AtomicU64, Ordering},
    task::Poll,
};
use tokio::sync::{Notify, oneshot};
use tokio_util::sync::CancellationToken;
use voyd_abi::task_status;

use crate::driver::Exit;
type Queue = RefCell<Vec<LocalBoxFuture<'static, ()>>>;
static NEXT_GROUP: AtomicU64 = AtomicU64::new(1);

pub(crate) struct Group<M: Machine> {
    pub grants: Grants,
    pub services: Option<Rc<dyn Primitives<M>>>,
    ended: RefCell<Option<Result<Value, crate::VoydExit>>>,
    output_bytes: Cell<usize>,
    spawned: Cell<usize>,
    exceeded: Cell<Option<(&'static str, usize)>>,
    id: u64,
    tasks: RefCell<Registry<Task<M::Handle>>>,
    jobs: Weak<Queue>,
    cancel: CancellationToken,
    turns: Turns,
}

impl<M: Machine> Group<M> {
    pub fn output(&self, bytes: usize) -> Result<()> {
        self.charge(
            "maxOutputBytes",
            self.grants.max_output_bytes,
            &self.output_bytes,
            bytes,
        )
    }
    fn charge(
        &self,
        name: &'static str,
        maximum: Option<usize>,
        used: &Cell<usize>,
        amount: usize,
    ) -> Result<()> {
        if let Some(maximum) = maximum {
            if amount > maximum - used.get() {
                self.exceeded.set(Some((name, maximum)));
                self.cancel.cancel();
                anyhow::bail!("Voyd execution exceeded {name} ({maximum})")
            }
            used.set(used.get() + amount);
        }
        Ok(())
    }
    pub async fn delivery(&self) {
        if self.tasks.borrow().started() {
            Turns::wait(&self.turns.replies).await;
        }
    }
    pub fn end(&self, v: Result<Value, crate::VoydExit>) {
        self.ended.replace(Some(v));
        self.cancel.cancel();
    }
}

/// Keep spawn, join and publication distinct even when an executor can
/// poll a self-woken future repeatedly. An asynchronous host result is
/// delivered after runnable local continuations have had their turns.
#[derive(Default)]
struct Turns {
    local: RefCell<Vec<oneshot::Sender<()>>>,
    replies: RefCell<Vec<oneshot::Sender<()>>>,
}

impl Turns {
    async fn join(&self) {
        Self::wait(&self.local).await
    }
    async fn wait(queue: &RefCell<Vec<oneshot::Sender<()>>>) {
        let (resume, wait) = oneshot::channel();
        queue.borrow_mut().push(resume);
        let _ = wait.await;
    }
    fn wake(&self) {
        for next in [&self.local, &self.replies] {
            let mut woke = false;
            for wake in next.borrow_mut().drain(..) {
                woke |= wake.send(()).is_ok();
            }
            if woke {
                return;
            }
        }
    }
}

pub(crate) struct Task<V> {
    pub cancel: CancellationToken,
    children: RefCell<HashMap<u64, Rc<Task<V>>>>,
    owner: Weak<Task<V>>,
    deliveries: Cell<usize>,
    result: OnceCell<Completion<V>>,
    observed: Cell<bool>,
    done: Notify,
}

enum Completion<V> {
    Done(V),
    Failed(anyhow::Error),
    Cancelled,
}

struct Delivery<'a, V>(&'a Task<V>);
impl<V> Drop for Delivery<'_, V> {
    fn drop(&mut self) {
        self.0.deliveries.set(self.0.deliveries.get() - 1);
        self.0.done.notify_waiters();
    }
}
impl<V> Task<V> {
    fn release(&self, index: u64) {
        if let Some(owner) = self.owner.upgrade() {
            owner.children.borrow_mut().remove(&index);
        }
    }
    fn new(cancel: CancellationToken, owner: Weak<Task<V>>) -> Rc<Self> {
        Rc::new(Self {
            cancel,
            children: RefCell::new(HashMap::new()),
            owner,
            deliveries: Cell::default(),
            result: OnceCell::new(),
            observed: Cell::new(false),
            done: Notify::new(),
        })
    }

    async fn wait(&self) -> &Completion<V> {
        loop {
            if let Some(value) = self.result.get() {
                return value;
            }
            self.done.notified().await;
        }
    }

    async fn join(&self) -> Result<()> {
        let mut children = FuturesUnordered::new();
        for child in self.children.take().into_values() {
            children.push(async move {
                if let Completion::Failed(message) = child.wait().await {
                    // Only an await which actually delivers the result
                    // observes it. A cancelled waiter must release its claim.
                    while !child.observed.get() && child.deliveries.get() != 0 {
                        child.done.notified().await;
                    }
                    if !child.observed.get() {
                        return Err(anyhow::anyhow!(message.root_cause().to_string())
                            .context("Unobserved child failure"));
                    }
                }
                Ok(())
            });
        }
        while let Some(result) = children.next().await {
            result?;
        }
        Ok(())
    }
}

pub(crate) async fn drive_group<M: Machine>(
    runtime: Runtime<M>,
    step: Outcome<M::Handle>,
    grants: Grants,
    services: Option<Rc<dyn Primitives<M>>>,
) -> Result<Exit<M::Handle>> {
    let jobs = Rc::new(Queue::default());
    let cancel = grants
        .cancellation
        .as_ref()
        .map(CancellationToken::child_token)
        .unwrap_or_default();
    let root = Context {
        runtime,
        task: Task::new(cancel.child_token(), Weak::new()),
        group: Rc::new(Group {
            ended: RefCell::new(None),
            output_bytes: Cell::default(),
            spawned: Cell::default(),
            exceeded: Cell::default(),
            id: NEXT_GROUP.fetch_add(1, Ordering::Relaxed),
            grants,
            services,
            cancel: cancel.clone(),
            jobs: Rc::downgrade(&jobs),
            turns: Turns::default(),
            tasks: RefCell::new(Registry::new()),
        }),
    };
    let mut main = pin!(async {
        let value = root.drive(step).await?;
        root.task.join().await?;
        Ok::<_, anyhow::Error>(Exit::Done(value))
    });
    let mut work = FuturesUnordered::new();
    let mut answer = None;
    poll_fn(|cx| {
        if answer.is_none()
            && let Poll::Ready(result) = main.as_mut().poll(cx)
        {
            if result.is_err() {
                cancel.cancel();
            }
            answer = Some(result);
        }
        // Jobs may recursively enqueue children. No queue borrow crosses a
        // poll, and no future holds a strong back-reference to this queue.
        loop {
            work.extend(jobs.take());
            while let Poll::Ready(Some(())) = work.poll_next_unpin(cx) {}
            if jobs.borrow().is_empty() {
                break;
            }
        }
        root.group.turns.wake();
        // End and limit failures cancel the group. Its suspended tasks
        // must drain their finalizers before the caller can drop the store.
        if work.is_empty()
            && let Some(result) = answer.take()
        {
            if let Some((name, maximum)) = root.group.exceeded.get() {
                return Poll::Ready(Err(anyhow::anyhow!(
                    "Voyd execution exceeded {name} ({maximum})"
                )));
            }
            if let Some(value) = root.group.ended.take()
                && !result
                    .as_ref()
                    .is_err_and(|e| e.is::<crate::CleanupFailure>())
            {
                return Poll::Ready(Ok(Exit::Ended(value)));
            }
            return Poll::Ready(result);
        }
        Poll::Pending
    })
    .await
}

impl<M: Machine> Context<M> {
    pub(crate) async fn spawn(
        &self,
        detached: bool,
        request: &M::Handle,
    ) -> Result<Reply<M::Handle>> {
        self.group.charge(
            "maxTasks",
            self.group.grants.max_tasks,
            &self.group.spawned,
            1,
        )?;
        let owner = if detached {
            &self.group.cancel
        } else {
            &self.task.cancel
        };
        let parent = if detached {
            Weak::new()
        } else {
            Rc::downgrade(&self.task)
        };
        let task = Task::new(owner.child_token(), parent);
        let id = self
            .group
            .tasks
            .borrow_mut()
            .insert(self.group.id, task.clone());
        let index = id.index;
        if !detached {
            self.task.children.borrow_mut().insert(index, task.clone());
        }
        let child = Self {
            runtime: self.runtime.clone(),
            group: self.group.clone(),
            task,
        };
        let (started, first_turn) = oneshot::channel();
        let token = request.clone();
        let queue = self
            .group
            .jobs
            .upgrade()
            .ok_or_else(|| anyhow::anyhow!("Task group closed"))?;
        queue.borrow_mut().push(Box::pin(async move {
            let outcome = child.child(token, started).await;
            if detached && let Completion::Failed(error) = &outcome {
                eprintln!("Detached task failed: {error:#}");
            }
            if !matches!(outcome, Completion::Failed(_)) {
                child.task.release(index);
            }
            let _ = child.task.result.set(outcome);
            child.task.done.notify_waiters();
        }));
        drop(queue);
        // A parent may resume only after the child has taken its first turn.
        first_turn.await?;
        Ok(Reply::Task(id))
    }

    async fn child(&self, token: M::Handle, started: oneshot::Sender<()>) -> Completion<M::Handle> {
        let run = async {
            let first = self.runtime.turn(|m| m.fork(&token));
            self.group.turns.local.borrow_mut().push(started);
            let outcome = match first {
                Ok(step) => self.drive(step).await,
                Err(err) => Err(err),
            };
            self.group.turns.join().await;
            let value = outcome?;
            self.task.join().await?;
            Ok::<_, anyhow::Error>(value)
        };
        let cancel = &self.task.cancel;
        let result = run.await;
        // Returning a value doesn't end the cancellation window until the
        // join turn. Failure cancels attached descendants, never detached work.
        self.group.turns.join().await;
        if cancel.is_cancelled() {
            if let Err(error) = result
                && error.is::<crate::CleanupFailure>()
            {
                eprintln!("Voyd cleanup during cancellation failed: {error:#}");
            }
            return Completion::Cancelled;
        }
        match result {
            Ok(value) => Completion::Done(value),
            Err(error) => {
                cancel.cancel();
                Completion::Failed(error)
            }
        }
    }

    pub(crate) async fn observe(
        &self,
        cancel: bool,
        token: &M::Handle,
    ) -> Result<Reply<M::Handle>> {
        let id = self.runtime.turn(|m| m.task(token))?;
        ensure!(
            id.group == self.group.id,
            "Task handle belongs to another run"
        );
        let child = self
            .group
            .tasks
            .borrow()
            .get(&id)
            .ok_or_else(|| anyhow::anyhow!("Unknown task"))?;
        if cancel {
            let accepted = child.result.get().is_none() && !child.cancel.is_cancelled();
            if accepted {
                child.cancel.cancel();
            }
            return Ok(Reply::Data(Value::Bool(accepted)));
        }
        ensure!(
            !Rc::ptr_eq(&child, &self.task),
            "Task cannot wait on itself"
        );
        child.deliveries.set(child.deliveries.get() + 1);
        let _claim = Delivery(&child);
        let result = child.wait().await;
        child.observed.set(true);
        child.release(id.index);
        Ok(match result {
            Completion::Done(value) => Reply::Joined {
                status: task_status::OK,
                value: value.clone(),
            },
            Completion::Cancelled => Reply::Joined {
                status: task_status::CANCELLED,
                value: Default::default(),
            },
            Completion::Failed(message) => Reply::Failed(message.root_cause().to_string()),
        })
    }
}
