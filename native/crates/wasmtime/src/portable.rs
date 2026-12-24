//! Import-free WIT providers with synchronous calls and typed suspension. Each component has its own store. The
//! application retains its WasmGC ABI and never shares pointers with it.
mod codec;
mod contract;
mod suspension;
use crate::{
    Collection,
    bindings::{Local, Turn},
};
use anyhow::{Context, Result, bail, ensure};
use codec::{Budget, LIMIT, Lift, Plan, Shape};
use std::{cell::RefCell, rc::Rc};
use voyd_abi::adapter::Contract;
use voyd_runtime::Adapter;
use wasmtime::{
    Store,
    component::{Component, Func, Linker, TypedFunc, Val},
};

pub struct Portable {
    component: Component,
    #[cfg(feature = "compiler")]
    descriptor: Vec<u8>,
    contract: Contract,
    exports: Vec<contract::Exports>,
}

impl Portable {
    #[cfg(feature = "compiler")]
    pub fn compile(bytes: &[u8]) -> Result<Self> {
        let descriptor = voyd_abi::component_contract(bytes)?;
        let component = Component::new(&Collection::default().engine()?, bytes)?;
        Self::checked(component, descriptor)
    }

    #[cfg(feature = "compiler")]
    pub fn precompile(bytes: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
        let provider = Self::compile(bytes)?;
        Ok((provider.component.serialize()?, provider.descriptor))
    }

    /// # Safety
    /// Only deserialize the unmodified output of the trusted local image
    /// builder. Never use machine code supplied by a provider package.
    pub unsafe fn from_embedded(image: &'static [u8], descriptor: &'static [u8]) -> Result<Self> {
        // SAFETY: The caller ensures provenance and a matching Wasmtime.
        let component = unsafe { Component::deserialize(&Collection::default().engine()?, image)? };
        Self::checked(component, descriptor)
    }

    fn checked(component: Component, descriptor: &[u8]) -> Result<Self> {
        let contract = Contract::parse(descriptor)?;
        let exports = contract::validate(&component, &contract)?;
        Ok(Self {
            component,
            #[cfg(feature = "compiler")]
            descriptor: descriptor.into(),
            contract,
            exports,
        })
    }

    pub fn interfaces(&self) -> impl Iterator<Item = &str> {
        self.contract
            .interfaces
            .iter()
            .map(|i| i.interface_id.as_str())
    }

    pub fn adapter(self) -> Result<Adapter> {
        let provider = Rc::new(Provider {
            component: self.component,
            exports: self.exports,
            active: RefCell::new(None),
        });
        let calls = (0..provider.exports.len())
            .map(|index| Method {
                provider: provider.clone(),
                index,
            })
            .collect();
        Adapter::direct(self.contract, calls)
    }
}

pub(super) use codec::Plan as Conversion;

pub(super) struct Method {
    index: usize,
    provider: Rc<Provider>,
}

impl Method {
    pub fn invoke(&self, turn: &mut Turn<'_>, plan: &Plan, args: Local) -> Result<Local> {
        ensure!(
            turn.len(args)? as usize == plan.params.len(),
            "Unexpected component arity"
        );
        // Use Wasmtime's slice specialization instead of a Val per byte.
        if let ([Shape::Bytes], Shape::Bytes) = (&plan.params[..], &plan.output) {
            let input = turn.at((args, 0))?;
            ensure!(
                turn.byte_len(input)? as usize <= LIMIT,
                "Portable adapter transfer too large"
            );
            let data = turn.read_bytes(input)?;
            let bytes = self.provider.call(self.index, |store, func| {
                let typed = match func.bytes {
                    Some(typed) => typed,
                    None => {
                        let typed = func.handle.typed(&*store)?;
                        func.bytes = Some(typed);
                        typed
                    }
                };
                let (result,) = typed.call(store, (data,))?;
                Ok(result)
            })?;
            ensure!(bytes.len() <= LIMIT, "Portable adapter transfer too large");
            return turn.make_text("Bytes", &bytes);
        }
        let mut budget = Budget::default();
        let mut inputs = Vec::with_capacity(plan.params.len());
        for (index, shape) in plan.params.iter().enumerate() {
            let arg = turn.at((args, index as i32))?;
            inputs.push(shape.lower(turn, arg, &mut budget)?);
        }
        let output = self.provider.call(self.index, |store, func| {
            let mut results = [Val::Bool(false)];
            func.handle.call(store, &inputs, &mut results)?;
            let [Val::Result(value)] = results else {
                bail!("Expected component result")
            };
            match value {
                Ok(v) => Ok(Ok(v)),
                Err(Some(err)) => match *err {
                    Val::String(message) => Ok(Err(message)),
                    _ => bail!("Expected component failure message"),
                },
                _ => bail!("Missing failure message"),
            }
        })?;
        match output {
            Some(v) => plan.output.lift(turn, *v, &mut Lift::default()),
            None if matches!(plan.output, Shape::Void) => Ok(None),
            None => bail!("Missing component result"),
        }
    }
}

type BytesFn = TypedFunc<(Vec<u8>,), (Result<Vec<u8>, String>,)>;

struct Provider {
    component: Component,
    exports: Vec<contract::Exports>,
    active: RefCell<Option<Session>>,
}

struct Session {
    store: Store<()>,
    functions: Vec<Bound>,
}

struct Bound {
    handle: Func,
    bytes: Option<BytesFn>,
}

impl Provider {
    fn instantiate(&self) -> Result<Session> {
        let engine = self.component.engine();
        let mut store = Store::new(engine, ());
        let instance = Linker::new(engine).instantiate(&mut store, &self.component)?;
        let functions = self
            .exports
            .iter()
            .map(|index| {
                instance
                    .get_func(&mut store, index.start)
                    .map(|handle| Bound {
                        handle,
                        bytes: None,
                    })
                    .context("Missing component binding")
            })
            .collect::<Result<_>>()?;
        Ok(Session { store, functions })
    }

    fn call<T>(
        &self,
        index: usize,
        invoke: impl FnOnce(&mut Store<()>, &mut Bound) -> Result<Result<T, String>>,
    ) -> Result<T> {
        let mut slot = self
            .active
            .try_borrow_mut()
            .context("Reentrant portable adapter")?;
        let mut session = match slot.take() {
            Some(session) => session,
            None => self.instantiate()?,
        };
        // Wasmtime 51 performs post-return automatically. Discard the entire
        // store on a trap, but retain it across ordinary WIT result errors.
        let result = invoke(&mut session.store, &mut session.functions[index])?;
        *slot = Some(session);
        result.map_err(anyhow::Error::msg)
    }
}
