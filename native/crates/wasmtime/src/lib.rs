//! Wasmtime embedding of the public Voyd ABI. Guest values are opaque and
//! garbage-collected. No host call knows a Wasm struct field offset.
mod adapters;
mod bindings;
mod callback;
mod calls;
#[cfg(feature = "components")]
mod portable;
pub use callback::Callback;
pub use calls::Handle;
#[cfg(feature = "components")]
pub use portable::Portable;
mod values;

use adapters::{Link, State};
use anyhow::{Result, ensure};
use bindings::{Bindings, Turn};
use std::rc::Rc;
use voyd_abi::Metadata;
use voyd_runtime::{Outcome, suppress};
use wasmtime::error::Context;
use wasmtime::{AsContextMut, Collector, Config, Engine, Instance, Module, RootScope, Store};

#[derive(Clone, Copy, Default)]
pub enum Collection {
    #[default]
    Copying,
    Deferred,
}
impl Collection {
    fn engine(self) -> Result<Engine> {
        self.engine_with_heap(0)
    }

    fn engine_with_heap(self, initial_bytes: u64) -> Result<Engine> {
        let mut config = Config::new();
        if initial_bytes > 0 {
            config.gc_heap_initial_size(initial_bytes);
        }
        config
            .wasm_gc(true)
            .wasm_function_references(true)
            .wasm_tail_call(true)
            .collector(match self {
                Self::Copying => Collector::Copying,
                Self::Deferred => Collector::DeferredReferenceCounting,
            });
        Ok(Engine::new(&config)?)
    }
}

pub struct Program {
    module: Module,
    meta: Rc<Metadata>,
}

impl Program {
    #[cfg(feature = "compiler")]
    pub fn compile(wasm: &[u8], collection: Collection) -> Result<Self> {
        Self::compile_with_initial_heap(wasm, collection, 0)
    }

    /// Start each instance with a GC heap sized for the expected live data.
    /// This is a starting capacity in bytes, not a limit on growth.
    /// Pass zero to retain Wasmtime's default.
    #[cfg(feature = "compiler")]
    pub fn compile_with_initial_heap(
        wasm: &[u8],
        collection: Collection,
        initial_bytes: u64,
    ) -> Result<Self> {
        let meta = Rc::new(Metadata::parse(voyd_abi::section(wasm)?)?);
        let module = Module::new(&collection.engine_with_heap(initial_bytes)?, wasm)?;
        Self::checked(module, meta)
    }

    /// Build an image locally. Only the image builder uses serialized code.
    #[cfg(feature = "compiler")]
    pub fn precompile(wasm: &[u8], collection: Collection) -> Result<(Vec<u8>, &[u8])> {
        let program = Self::compile(wasm, collection)?;
        Ok((program.module.serialize()?, voyd_abi::section(wasm)?))
    }

    /// Load a statically linked image made by the native builder.
    ///
    /// # Safety
    /// The code must be unmodified output from Wasmtime's own serializer.
    /// Never pass application-supplied bytes, user paths or network data.
    pub unsafe fn from_embedded(
        code: &'static [u8],
        section: &'static [u8],
        collection: Collection,
    ) -> Result<Self> {
        let meta = Rc::new(Metadata::parse(section)?);
        // SAFETY: The caller must uphold Module::deserialize's provenance requirement.
        let module = unsafe { Module::deserialize(&collection.engine()?, code)? };
        Self::checked(module, meta)
    }

    fn checked(module: Module, meta: Rc<Metadata>) -> Result<Self> {
        for import in module.imports() {
            ensure!(
                import.module() == "voyd" && import.name() == "external",
                "Unsupported native import {}.{}",
                import.module(),
                import.name()
            );
        }
        for (name, sig) in &meta.exports {
            let export = sig.wasm_name.as_ref().unwrap_or(name);
            ensure!(
                module.get_export(export).is_some(),
                "Missing public export {export}"
            );
        }
        Ok(Self { module, meta })
    }

    pub fn metadata(&self) -> &Metadata {
        &self.meta
    }

    pub fn instantiate(&self) -> Result<Guest> {
        let mut store = Store::new(self.module.engine(), State::default());
        let imports = self
            .module
            .imports()
            .map(|_| wasmtime::Func::wrap(&mut store, adapters::external).into())
            .collect::<Vec<_>>();
        let instance = Instance::new(&mut store, &self.module, &imports)
            .context("Cannot instantiate Voyd module")?;
        let link = Rc::new(Link {
            owner: Rc::new(()),
            instance,
            api: Bindings::new(&mut store, instance, &self.meta)?,
            meta: self.meta.clone(),
        });
        store.data_mut().link = Some(link.clone());
        Ok(Guest { store, link })
    }
}

pub struct Guest {
    store: Store<State>,
    link: Rc<Link>,
}

impl Guest {
    pub fn metrics(&mut self) -> Result<serde_json::Value> {
        ensure!(
            self.link.meta.instrument,
            "Expected instrumented Voyd module"
        );
        let mut read = |name: &str| -> Result<u32> {
            let f = self
                .link
                .instance
                .get_typed_func::<(), i32>(&mut self.store, &format!("$metric.{name}"))?;
            Ok(f.call(&mut self.store, ())? as u32)
        };
        ensure!(
            read("liveFrames")? == 0,
            "Unbalanced Voyd frame counters on return"
        );
        let mut report = serde_json::json!({});
        for key in voyd_abi::METRICS {
            report[*key] = read(key)?.into();
        }
        ensure!(
            report["peakLiveFrames"] != 0,
            "Missing live frame observations"
        );
        Ok(report)
    }

    pub fn heap_capacity(&self) -> usize {
        self.store.gc_heap_capacity()
    }

    fn transfer(
        &mut self,
        work: impl FnOnce(&mut Turn<'_>) -> Result<Outcome<Handle>>,
    ) -> Result<Outcome<Handle>> {
        let mut roots = RootScope::new(&mut self.store);
        let mut turn = self.link.turn(roots.as_context_mut());
        let mut step = work(&mut turn);
        let mut primary = None;
        loop {
            match step {
                Ok(mut outcome @ Outcome::Waiting { .. }) => {
                    if let Outcome::Waiting {
                        ref mut failure, ..
                    } = outcome
                    {
                        *failure = primary;
                    }
                    return Ok(outcome);
                }
                Ok(done) => {
                    return match primary {
                        Some(error) => Err(error),
                        None => Ok(done),
                    };
                }
                Err(error) => {
                    let failure = turn.failure(error);
                    let failure = match primary {
                        Some(first) => suppress(first, failure),
                        None => failure,
                    };
                    let state = if turn.api.detach.is_some() {
                        turn.detach(())?
                    } else {
                        None
                    };
                    if turn.api.reset_panic.is_some() {
                        turn.reset_panic(())?;
                    }
                    if state.is_none() {
                        return Err(failure);
                    }
                    primary = Some(failure);
                    step = turn.unwind_panic(state).and_then(|v| turn.outcome(v, true));
                }
            }
        }
    }

    fn turn<R>(&mut self, work: impl FnOnce(&mut Turn<'_>) -> Result<R>) -> Result<R> {
        let mut roots = RootScope::new(&mut self.store);
        let mut turn = self.link.turn(roots.as_context_mut());
        match work(&mut turn) {
            Ok(result) => Ok(result),
            Err(error) => {
                let error = turn.failure(error);
                if turn.api.reset_panic.is_some() {
                    turn.reset_panic(())?;
                }
                Err(error)
            }
        }
    }
}

impl Turn<'_> {
    fn failure(&mut self, error: anyhow::Error) -> anyhow::Error {
        let Some(i) = self.panic_site(()).ok().filter(|i| *i >= 0) else {
            return error;
        };
        let message = self
            .panic_message(())
            .and_then(|v| self.string(v))
            .unwrap_or_else(|_| "Voyd panic".into());
        let span = self
            .meta
            .site(i as usize)
            .map(|s| s.span.to_string())
            .unwrap_or_default();
        anyhow::anyhow!(message).context(format!("Voyd panic at {span}"))
    }
}
