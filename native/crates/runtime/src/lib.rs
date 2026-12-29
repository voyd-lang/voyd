//! Engine-independent host contract. A turn is synchronous. All guest
//! references retained between turns are owned by the originating instance.
use anyhow::Result;
use serde_json::Value;
use std::rc::Rc;
use voyd_abi::{Metadata, scalar};

#[derive(Clone)]
pub struct Closure<V> {
    pub target: i32,
    pub captures: V,
    pub count: usize,
}

pub enum Outcome<V> {
    Done(V),
    Waiting {
        token: V,
        site: usize,
        cleaning: bool,
        failure: Option<anyhow::Error>,
    },
}

/// One-shot engine continuation. The scheduler sees only owned operation
/// data. Dropping an unfinished request releases the entire invocation.
pub type AdapterResume<M> = Box<dyn FnOnce(&mut M, Value) -> Result<AdapterStep<M>>>;
pub enum AdapterStep<M: Machine> {
    Done(M::Handle),
    Request {
        port: usize,
        args: Vec<Value>,
        resume: AdapterResume<M>,
    },
}

pub enum Reply<V> {
    Adapter(V),
    Data(Value),
    Task(TaskId),
    Joined { status: i32, value: V },
    Failed(String),
}

mod registry;
pub use registry::TaskId;

/// The continuation backend is private to the engine. In particular, the
/// scheduler never assumes a frame layout or holds a mutable store over I/O.
pub trait Machine: 'static {
    type Handle: Clone + Default + 'static;
    /// A prepared callback may bind the optional scalar entry or use the
    /// ordinary closure ABI. Only final results pass through projection.
    type Callback: 'static;
    /// The synchronous import may only see the current invocation's grants.
    fn with_adapters<T>(
        &mut self,
        adapters: &Adapters,
        turn: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T>;
    fn bind(
        &mut self,
        closure: Closure<Self::Handle>,
        input: Option<&str>,
        output: &str,
    ) -> Result<Self::Callback>;
    fn begin(&mut self, callback: &Self::Callback, args: &[Value])
    -> Result<Outcome<Self::Handle>>;
    /// Engines that publish a scalar layout accept validated lane inputs.
    fn scalar_layout(_callback: &Self::Callback) -> Option<&scalar::Layout> {
        None
    }
    fn begin_scalars(
        &mut self,
        _callback: &Self::Callback,
        _input: &scalar::Input,
    ) -> Result<Outcome<Self::Handle>> {
        anyhow::bail!("No scalar callback entry")
    }
    fn project(&mut self, callback: &Self::Callback, value: Self::Handle) -> Result<Self::Handle>;
    fn metadata(&self) -> Rc<Metadata>;
    fn begin_adapter(
        &mut self,
        _binding: &dyn std::any::Any,
        _site: usize,
        _token: &Self::Handle,
    ) -> Result<AdapterStep<Self>>
    where
        Self: Sized,
    {
        anyhow::bail!("No component backend available")
    }
    fn start(&mut self, entry: &str, args: &[Value]) -> Result<Outcome<Self::Handle>>;
    fn apply(
        &mut self,
        closure: &Closure<Self::Handle>,
        args: &[Value],
        input_shape: Option<&str>,
    ) -> Result<Outcome<Self::Handle>>;
    /// Preserve wide integers, bytes and exceptional floats as tagged data.
    fn typed_value(&mut self, handle: &Self::Handle, ty: &str) -> Result<Value>;
    fn type_id(&mut self, handle: &Self::Handle) -> Result<String>;
    fn value(&mut self, handle: Self::Handle, ty: &str) -> Result<Value>;
    fn argument(&mut self, token: &Self::Handle, index: usize, ty: &str) -> Result<Value>;
    fn arguments(
        &mut self,
        token: &Self::Handle,
        operation: &voyd_abi::Operation,
    ) -> Result<Vec<Value>>;
    fn closure(&mut self, token: &Self::Handle, index: usize) -> Result<Closure<Self::Handle>>;
    fn task(&mut self, token: &Self::Handle) -> Result<TaskId>;
    fn fork(&mut self, token: &Self::Handle) -> Result<Outcome<Self::Handle>>;
    /// A failed reply may leave a live request for the driver to abandon.
    fn resume(
        &mut self,
        token: &Self::Handle,
        site: usize,
        answer: Reply<Self::Handle>,
    ) -> Result<Outcome<Self::Handle>>;
    /// Hard release on host termination. Cooperative exits use abandon.
    fn cancel(&mut self, token: &Self::Handle) -> Result<()>;
    /// Abandon a live request, allowing a consumed token after a trap.
    fn abandon(&mut self, token: &Self::Handle) -> Result<Outcome<Self::Handle>>;
    /// Finish the current cleanup before delivering cancellation.
    fn cancel_after(&mut self, token: &Self::Handle) -> Result<()>;
}

pub mod adapters;
pub use adapters::{Adapter, AdapterGrant, Adapters, Registry};
mod driver;
mod grants;
mod tasks;
pub use driver::{CleanupFailure, Context, InvalidInput, Primitives, Runtime, VoydExit, suppress};
pub use grants::{Action, Grants, StandardGrant, standard_grant};
