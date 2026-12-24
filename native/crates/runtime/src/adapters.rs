//! Providers, installation and per-invocation grants are separate. A
//! package can provide several interfaces without exposing all of them.
use anyhow::{Context, Result, ensure};
use futures::future::LocalBoxFuture;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};
use voyd_abi::{
    Metadata,
    adapter::{Contract, Function, Kind},
};

pub type SyncFn = Box<dyn Fn(Vec<Value>) -> Result<Value>>;
pub type AsyncFn = Box<dyn Fn(Vec<Value>) -> LocalBoxFuture<'static, Result<Value>>>;
pub type Binding<'a, F> = (&'a str, &'a str, F);

enum Handler {
    Sync(SyncFn),
    Async(AsyncFn),
    // The scheduler never sees engine values. Only the invoking backend can
    // recover its own typed binding after the normal contract/grant checks.
    Direct(Box<dyn std::any::Any>),
}

pub enum Synchronous<'a, T> {
    Host(&'a SyncFn),
    Direct(&'a T),
}

struct Entry {
    contract: Function,
    handler: Handler,
}

type Methods = HashMap<String, Entry>;

pub struct Adapter {
    interfaces: HashMap<String, Rc<Methods>>,
}

impl Adapter {
    /// Generated bindings use only ordinary Rust callbacks and wire data.
    /// This keeps provider crates independent of the runtime and engine.
    pub fn new(
        contract: &[u8],
        sync: Vec<Binding<'_, SyncFn>>,
        asynchronous: Vec<Binding<'_, AsyncFn>>,
    ) -> Result<Self> {
        let contract = Contract::parse(contract)?;
        let handlers = sync
            .into_iter()
            .map(|(id, name, f)| (id, name, Handler::Sync(f)))
            .chain(
                asynchronous
                    .into_iter()
                    .map(|(id, name, f)| (id, name, Handler::Async(f))),
            );
        Self::checked(contract, handlers)
    }

    pub fn direct<T: 'static>(contract: Contract, bindings: Vec<T>) -> Result<Self> {
        ensure!(
            contract.functions.len() == bindings.len(),
            "Wrong number of component bindings"
        );
        let names = contract
            .functions
            .iter()
            .map(|f| (f.interface_id.clone(), f.function_name.clone()))
            .collect::<Vec<_>>();
        Self::checked(
            contract,
            names.iter().zip(bindings).map(|((id, name), binding)| {
                (
                    id.as_str(),
                    name.as_str(),
                    Handler::Direct(Box::new(binding)),
                )
            }),
        )
    }

    fn checked<'a>(
        contract: Contract,
        handlers: impl Iterator<Item = Binding<'a, Handler>>,
    ) -> Result<Self> {
        let mut bindings = HashMap::new();
        for (id, name, handler) in handlers {
            ensure!(
                bindings
                    .insert((id.to_owned(), name.to_owned()), handler)
                    .is_none(),
                "Duplicate adapter binding {id}::{name}"
            );
        }
        let mut interfaces = HashMap::<String, Methods>::new();
        for f in contract.functions {
            let id = &f.interface_id;
            let name = &f.function_name;
            let handler = bindings
                .remove(&(id.clone(), name.clone()))
                .with_context(|| format!("Missing adapter binding {id}::{name}"))?;
            ensure!(
                matches!(handler, Handler::Sync(_) | Handler::Direct(_)) == (f.kind == Kind::Sync),
                "Incorrect adapter binding kind for {id}::{name}"
            );
            interfaces.entry(id.clone()).or_default().insert(
                name.clone(),
                Entry {
                    contract: f,
                    handler,
                },
            );
        }
        ensure!(bindings.is_empty(), "Undeclared adapter bindings");
        Ok(Self {
            interfaces: interfaces
                .into_iter()
                .map(|(k, v)| (k, Rc::new(v)))
                .collect(),
        })
    }
}

#[derive(Default)]
pub struct Registry {
    providers: HashMap<String, Rc<Methods>>,
}

impl Registry {
    pub fn install(&mut self, adapter: Adapter, ids: &[&str]) -> Result<()> {
        let mut selected = HashSet::new();
        for &id in ids {
            ensure!(
                selected.insert(id) && !self.providers.contains_key(id),
                "Duplicate provider for {id}"
            );
            ensure!(
                adapter.interfaces.contains_key(id),
                "Missing provider interface {id}"
            );
        }
        for id in selected {
            self.providers
                .insert(id.to_owned(), adapter.interfaces[id].clone());
        }
        Ok(())
    }

    pub fn grant(&self, ids: &[String], capabilities: &[String]) -> Result<Adapters> {
        let mut access = Access::default();
        for id in ids {
            let provider = self
                .providers
                .get(id)
                .with_context(|| format!("Missing native package adapter for {id}. For a standalone image, rebuild with --include-adapter {id}"))?;
            access.providers.insert(id.clone(), provider.clone());
        }
        access.capabilities.extend(capabilities.iter().cloned());
        Ok(Adapters(Rc::new(access)))
    }

    /// Installed providers are checked at startup even if the entry only
    /// reaches a call later, for instance during an HTTP request.
    pub fn check(&self, meta: &Metadata) -> Result<()> {
        for f in meta.externals() {
            if let Some(methods) = self.providers.get(&f.interface_id) {
                resolve(methods, f)?;
            }
        }
        Ok(())
    }
}

fn resolve<'a>(methods: &'a Methods, expected: &Function) -> Result<&'a Handler> {
    let name = &expected.function_name;
    let id = &expected.interface_id;
    let entry = methods
        .get(name)
        .with_context(|| format!("Missing adapter function {id}::{name}"))?;
    ensure!(
        entry.contract == *expected,
        "Adapter contract mismatch for {id}::{name}"
    );
    Ok(&entry.handler)
}

#[derive(Default)]
struct Access {
    providers: HashMap<String, Rc<Methods>>,
    capabilities: HashSet<String>,
}

#[derive(Default, Clone)]
pub struct Adapters(Rc<Access>);

impl Adapters {
    fn lookup(&self, expected: &Function) -> Result<&Handler> {
        let id = &expected.interface_id;
        let methods = self.0.providers.get(id).with_context(|| {
            format!(
                "Missing native package adapter for {id}::{} (grant {id} to this invocation)",
                expected.function_name
            )
        })?;
        let implementation = resolve(methods, expected)?;
        for capability in &expected.capabilities {
            ensure!(
                self.0.capabilities.contains(capability),
                "Missing capability {capability} for {id}::{}",
                expected.function_name
            );
        }
        Ok(implementation)
    }
    pub fn synchronous<T: 'static>(&self, f: &Function) -> Result<Synchronous<'_, T>> {
        match self.lookup(f)? {
            Handler::Sync(h) => Ok(Synchronous::Host(h)),
            Handler::Direct(h) => Ok(Synchronous::Direct(
                h.downcast_ref()
                    .context("Adapter belongs to a different execution engine")?,
            )),
            Handler::Async(_) => anyhow::bail!("Invalid synchronous adapter invocation"),
        }
    }
    pub(crate) fn asynchronous(&self, f: &Function) -> Result<&AsyncFn> {
        let Handler::Async(handler) = self.lookup(f)? else {
            anyhow::bail!("Invalid asynchronous adapter invocation")
        };
        Ok(handler)
    }
}
