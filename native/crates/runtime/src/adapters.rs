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

pub(crate) enum Asynchronous<'a> {
    Host(&'a AsyncFn),
    Direct(&'a dyn std::any::Any),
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
        let mut bindings = HashMap::<&str, HashMap<&str, Handler>>::new();
        for (id, name, handler) in handlers {
            ensure!(
                bindings
                    .entry(id)
                    .or_default()
                    .insert(name, handler)
                    .is_none(),
                "Duplicate adapter binding {id}::{name}"
            );
        }
        let adapter = Self::checked(contract, |f| {
            bindings
                .get_mut(f.interface_id.as_str())?
                .remove(f.function_name.as_str())
        })?;
        ensure!(
            bindings.values().all(HashMap::is_empty),
            "Undeclared adapter bindings"
        );
        Ok(adapter)
    }

    pub fn direct<T: 'static>(contract: Contract, bindings: Vec<T>) -> Result<Self> {
        ensure!(
            contract.functions.len() == bindings.len(),
            "Wrong number of component bindings"
        );
        let mut entries = bindings.into_iter();
        Self::checked(contract, |_| {
            entries.next().map(|item| Handler::Direct(Box::new(item)))
        })
    }

    fn checked(
        contract: Contract,
        mut handler_for: impl FnMut(&Function) -> Option<Handler>,
    ) -> Result<Self> {
        let mut interfaces = HashMap::<String, Methods>::new();
        for f in contract.functions {
            let id = &f.interface_id;
            let name = &f.function_name;
            let handler =
                handler_for(&f).with_context(|| format!("Missing adapter binding {id}::{name}"))?;
            ensure!(
                matches!(handler, Handler::Direct(_))
                    || matches!(handler, Handler::Sync(_)) == (f.kind == Kind::Sync),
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
    // A linked provider owns its I/O. Only components dispatch through
    // the application's operation table, whose order is part of that ABI.
    let actual = &entry.contract;
    ensure!(
        actual.kind == expected.kind
            && actual.capabilities == expected.capabilities
            && actual.params == expected.params
            && actual.result == expected.result
            && (!matches!(entry.handler, Handler::Direct(_))
                || actual.operations == expected.operations),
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
        ensure!(f.kind == Kind::Sync, "Expected synchronous adapter");
        match self.lookup(f)? {
            Handler::Sync(h) => Ok(Synchronous::Host(h)),
            Handler::Direct(h) => Ok(Synchronous::Direct(
                h.downcast_ref()
                    .context("Adapter belongs to a different execution engine")?,
            )),
            Handler::Async(_) => anyhow::bail!("Invalid synchronous adapter invocation"),
        }
    }
    pub(crate) fn asynchronous(&self, f: &Function) -> Result<Asynchronous<'_>> {
        ensure!(f.kind == Kind::Async, "Expected asynchronous adapter");
        match self.lookup(f)? {
            Handler::Async(h) => Ok(Asynchronous::Host(h)),
            Handler::Direct(h) => Ok(Asynchronous::Direct(h.as_ref())),
            Handler::Sync(_) => anyhow::bail!("Invalid asynchronous adapter invocation"),
        }
    }
}
