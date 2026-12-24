//! A portable provider has an isolated store, no imports and a typed
//! descriptor. The transport carries plain data only, never GC references.
use crate::Collection;
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{cell::RefCell, rc::Rc};
use voyd_abi::adapter::{Contract, Kind};
use voyd_runtime::{Adapter, adapters::SyncFn};
use wasmtime::{Instance, Memory, Module, Store, TypedFunc};

#[cfg(feature = "compiler")]
const SECTION: &str = "voyd.adapter.1";
const MAX_BYTES: usize = 64 * 1024 * 1024;

pub struct Portable {
    module: Module,
    contract: Contract,
    descriptor: Vec<u8>,
}

impl Portable {
    #[cfg(feature = "compiler")]
    pub fn compile(wasm: &[u8]) -> Result<Self> {
        let bytes = voyd_abi::custom_section(wasm, SECTION)?;
        let module = Module::new(&Collection::default().engine()?, wasm)?;
        Self::checked(module, bytes)
    }

    #[cfg(feature = "compiler")]
    pub fn precompile(wasm: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
        let provider = Self::compile(wasm)?;
        Ok((provider.module.serialize()?, provider.descriptor))
    }

    /// # Safety
    /// Only pass the exact output of Portable::precompile made by the
    /// trusted local image build. Never deserialize external machine code.
    pub unsafe fn from_embedded(image: &'static [u8], descriptor: &'static [u8]) -> Result<Self> {
        // SAFETY: the caller guarantees the provenance of the embedded code.
        let module = unsafe { Module::deserialize(&Collection::default().engine()?, image)? };
        Self::checked(module, descriptor)
    }

    fn checked(module: Module, bytes: &[u8]) -> Result<Self> {
        ensure!(
            module.imports().next().is_none(),
            "Portable adapters cannot have imports"
        );
        let contract = Contract::parse(bytes)?;
        ensure!(
            !contract.functions.is_empty()
                && contract.functions.iter().all(|f| f.kind == Kind::Sync),
            "Portable adapters support pure synchronous functions only"
        );
        Ok(Self {
            module,
            contract,
            descriptor: bytes.to_vec(),
        })
    }

    pub fn interfaces(&self) -> impl Iterator<Item = &str> {
        self.contract
            .interfaces
            .iter()
            .map(|i| i.interface_id.as_str())
    }

    pub fn adapter(self) -> Result<Adapter> {
        let provider = Rc::new(RefCell::new(Provider::new(self.module)?));
        let bindings = self
            .contract
            .functions
            .iter()
            .enumerate()
            .map(|(index, f)| {
                let provider = provider.clone();
                let handler: SyncFn = Box::new(move |args| {
                    provider
                        .try_borrow_mut()
                        .context("Reentrant portable adapter")?
                        .invoke(index, args)
                });
                (f.interface_id.as_str(), f.function_name.as_str(), handler)
            })
            .collect();
        Adapter::new(&self.descriptor, bindings, vec![])
    }
}

struct Provider {
    module: Module,
    instance: Option<Session>,
}

impl Provider {
    fn new(module: Module) -> Result<Self> {
        Ok(Self {
            instance: Some(Session::new(&module)?),
            module,
        })
    }

    fn invoke(&mut self, index: usize, args: Vec<Value>) -> Result<Value> {
        // Retain the instance across successful calls and provider errors.
        // A trap may leave a partially updated buffer, so discard that store.
        let mut session = match self.instance.take() {
            Some(s) => s,
            None => Session::new(&self.module)?,
        };
        let (ok, value) = session.invoke(index, &args)?;
        self.instance = Some(session);
        if !ok {
            anyhow::bail!(
                "{}",
                value.as_str().context("Invalid portable adapter error")?
            );
        }
        Ok(value)
    }
}

struct Session {
    store: Store<()>,
    memory: Memory,
    allocate: TypedFunc<u32, u32>,
    call: TypedFunc<u32, u64>,
}

impl Session {
    fn new(module: &Module) -> Result<Self> {
        let mut store = Store::new(module.engine(), ());
        let instance = Instance::new(&mut store, module, &[])?;
        Ok(Self {
            memory: instance
                .get_memory(&mut store, "memory")
                .context("Missing portable adapter memory")?,
            allocate: instance.get_typed_func(&mut store, "voyd_adapter_alloc")?,
            call: instance.get_typed_func(&mut store, "voyd_adapter_call")?,
            store,
        })
    }
    fn invoke(&mut self, index: usize, args: &[Value]) -> Result<(bool, Value)> {
        let input = serde_json::to_vec(args)?;
        ensure!(
            input.len() <= MAX_BYTES,
            "Portable adapter arguments too large"
        );
        let at = self
            .allocate
            .call(&mut self.store, input.len().try_into()?)?;
        self.memory.write(&mut self.store, at as usize, &input)?;
        let reply = self.call.call(&mut self.store, index.try_into()?)?;
        let start = reply as u32 as usize;
        let length = (reply >> 32) as usize;
        ensure!(length <= MAX_BYTES, "Portable adapter reply too large");
        let data = self
            .memory
            .data(&self.store)
            .get(start..start.saturating_add(length))
            .context("Portable adapter reply outside memory")?;
        serde_json::from_slice(data).context("Invalid portable adapter reply")
    }
}
