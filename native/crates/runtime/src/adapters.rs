//! Providers, installation and per-invocation grants are separate. A
//! package can provide several interfaces without exposing all of them.
use crate::{Grants, grants::client_only};
use anyhow::{Context, Result, ensure};
use futures::future::LocalBoxFuture;
use serde_json::Value;
use std::{
    cell::OnceCell,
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
    Direct(&'a dyn std::any::Any, &'a Grants),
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
    name: String,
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
            name: contract.package_name,
            interfaces: interfaces
                .into_iter()
                .map(|(k, v)| (k, Rc::new(v)))
                .collect(),
        })
    }
}

#[derive(Default)]
pub struct Registry {
    providers: HashMap<String, Rc<Installed>>,
}

struct Installed {
    name: String,
    adapter: OnceCell<Adapter>,
    initialize: Option<fn() -> Result<Adapter>>,
}

impl Installed {
    fn load(&self) -> Result<&Adapter> {
        if let Some(adapter) = self.adapter.get() {
            return Ok(adapter);
        }
        let build = self.initialize.context("Missing adapter factory")?;
        self.adapter
            .set(build()?)
            .map_err(|_| anyhow::anyhow!("Reentrant adapter initialization"))?;
        self.adapter.get().context("Missing initialized adapter")
    }
}

/// An explicit method list must be satisfied in full. Without one, only
/// methods with fully approved rows are selected.
#[derive(Default)]
pub struct AdapterGrant<'a> {
    pub provider: Option<&'a str>,
    pub functions: Option<&'a [String]>,
    pub capabilities: &'a [String],
    pub delegated: Grants,
}

impl Registry {
    pub fn install(&mut self, adapter: Adapter, ids: &[&str]) -> Result<()> {
        for id in ids {
            ensure!(
                adapter.interfaces.contains_key(*id),
                "Missing provider interface {id}"
            );
        }
        self.add(
            ids,
            Installed {
                name: adapter.name.clone(),
                adapter: adapter.into(),
                initialize: None,
            },
        )
    }

    /// Linking a package is not a runtime grant. Do not initialize its
    /// factory until an invocation explicitly selects one of its interfaces.
    pub fn link(
        &mut self,
        name: &str,
        ids: &[&str],
        initialize: fn() -> Result<Adapter>,
    ) -> Result<()> {
        self.add(
            ids,
            Installed {
                name: name.to_owned(),
                adapter: OnceCell::new(),
                initialize: Some(initialize),
            },
        )
    }

    fn add(&mut self, ids: &[&str], installed: Installed) -> Result<()> {
        let mut selected = HashSet::new();
        for &id in ids {
            ensure!(
                selected.insert(id) && !self.providers.contains_key(id),
                "Duplicate provider for {id}"
            );
        }
        let installed = Rc::new(installed);
        for id in selected {
            self.providers.insert(id.to_owned(), installed.clone());
        }
        Ok(())
    }

    pub fn grant(&self, access: &mut Adapters, id: &str, grant: AdapterGrant<'_>) -> Result<()> {
        let provider = self.providers.get(id).with_context(|| {
            format!(
                "Missing native package adapter for {id}. \
                 For a standalone image, rebuild with --include-adapter {id}"
            )
        })?;
        if let Some(name) = grant.provider {
            ensure!(
                name == provider.name,
                "Expected provider {name} for {id}, found {}",
                provider.name
            );
        }
        let methods = provider
            .load()?
            .interfaces
            .get(id)
            .with_context(|| format!("Missing provider interface {id}"))?;
        let select = |entry: &Entry| {
            let f = &entry.contract;
            f.capabilities
                .iter()
                .find(|capability| {
                    !grant.capabilities.contains(capability)
                        && !(matches!(entry.handler, Handler::Direct(_))
                            && grant.delegated.covers(capability))
                })
                .cloned()
        };
        let mut names = HashSet::new();
        if let Some(functions) = grant.functions {
            ensure!(!functions.is_empty(), "Expected at least one function");
            for name in functions {
                let method = methods
                    .get(name)
                    .with_context(|| format!("Unknown external {id}::{name}"))?;
                if let Some(missing) = select(method) {
                    anyhow::bail!("Missing capability {missing} for {id}::{name}")
                }
                ensure!(
                    names.insert(name.clone()),
                    "Duplicate external grant for {id}::{name}"
                );
            }
        } else {
            for (name, method) in methods.iter() {
                if select(method).is_none() {
                    names.insert(name.clone());
                }
            }
        }
        let approved = Rc::make_mut(&mut access.granted)
            .entry(id.into())
            .or_insert_with(|| Approved {
                methods: methods.clone(),
                functions: HashMap::new(),
            });
        ensure!(
            Rc::ptr_eq(&approved.methods, methods),
            "Duplicate provider for {id}"
        );
        for name in &names {
            ensure!(
                !approved.functions.contains_key(name),
                "Duplicate external grant for {id}::{name}"
            );
        }
        for name in names {
            approved.functions.insert(name, grant.delegated.clone());
        }
        Ok(())
    }

    /// Check initialized packages before running, including calls made
    /// later by an HTTP handler. Checking alone never runs a factory.
    pub fn check(&self, meta: &Metadata) -> Result<()> {
        for f in meta.externals() {
            if let Some(adapter) = self
                .providers
                .get(&f.interface_id)
                .and_then(|p| p.adapter.get())
            {
                let methods = adapter
                    .interfaces
                    .get(&f.interface_id)
                    .with_context(|| format!("Missing provider interface {}", f.interface_id))?;
                resolve(methods, f)?;
            }
        }
        Ok(())
    }
}

fn needs_client(f: &Function) -> bool {
    f.capabilities.iter().any(|id| client_only(id))
        || f.operations
            .iter()
            .any(|op| client_only(&op.id) || client_only(&op.effect))
}

fn resolve<'a>(methods: &'a Methods, expected: &Function) -> Result<&'a Entry> {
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
    Ok(entry)
}

#[derive(Clone)]
struct Approved {
    methods: Rc<Methods>,
    functions: HashMap<String, Grants>,
}

#[derive(Default, Clone)]
pub struct Adapters {
    granted: Rc<HashMap<String, Approved>>,
    request: bool,
}

impl Adapters {
    pub(crate) fn scoped(&self, request: bool) -> Self {
        Self {
            granted: self.granted.clone(),
            request: request || self.request,
        }
    }

    fn denial(&self, expected: &Function, reason: &str) -> String {
        let key = format!("{}::{}", expected.interface_id, expected.function_name);
        let (scope, prefix) = if self.request {
            ("HTTP request", "--request-grant")
        } else {
            ("program", "--grant")
        };
        let description = format!("{reason} {key} in {scope}");
        if !expected.capabilities.is_empty() {
            return format!(
                "{description}. Approve {} on this function in --grants",
                expected.capabilities.join(", ")
            );
        }
        if key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_@.:-/".contains(&c))
        {
            return format!("{description}. Use {prefix} external:{key}");
        }
        description
    }

    fn lookup(&self, expected: &Function) -> Result<(&Handler, &Grants)> {
        let id = &expected.interface_id;
        let name = &expected.function_name;
        let provider = self
            .granted
            .get(id)
            .with_context(|| self.denial(expected, "Missing native package adapter grant for"))?;
        let delegated = provider
            .functions
            .get(name)
            .with_context(|| self.denial(expected, "External function denied:"))?;
        let entry = resolve(&provider.methods, expected)?;
        // Even linked callbacks which perform their own I/O must observe
        // request restrictions. Check both sides of a linked ABI, including
        // grants approved before the request scope was created.
        ensure!(
            !self.request
                || (!needs_client(expected)
                    && !needs_client(&entry.contract)
                    && !delegated.grants_client_access()),
            "Client-only operation unavailable in HTTP requests"
        );
        Ok((&entry.handler, delegated))
    }
    pub fn synchronous<T: 'static>(&self, f: &Function) -> Result<Synchronous<'_, T>> {
        ensure!(f.kind == Kind::Sync, "Expected synchronous adapter");
        match self.lookup(f)?.0 {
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
        let (handler, delegated) = self.lookup(f)?;
        match handler {
            Handler::Async(h) => Ok(Asynchronous::Host(h)),
            Handler::Direct(h) => Ok(Asynchronous::Direct(h.as_ref(), delegated)),
            Handler::Sync(_) => anyhow::bail!("Invalid asynchronous adapter invocation"),
        }
    }
}

#[test]
fn linked_client_operations_are_never_invoked_in_request_scope() -> Result<()> {
    use std::cell::Cell;
    use voyd_abi::adapter::{Port, Schema};

    // A linked callback owns its I/O and does not pass through Grants::perform.
    // Linked operation tables may differ even when the capability row agrees.
    let id = "tests:device/credentials@1";
    let called = Rc::new(Cell::new(0));
    let function = |effect: &str, operation: &str| Function {
        kind: Kind::Async,
        interface_id: id.into(),
        function_name: "read".into(),
        capabilities: vec![effect.into()],
        operations: vec![Port {
            id: operation.into(),
            effect: effect.into(),
            params: vec![],
            result: Schema::Void,
        }],
        params: vec![],
        result: Schema::Void,
    };
    for (effect, installed, expected, allowed) in [
        ("voyd.auth.client", "device.read", "device.read", false),
        (
            "voyd.auth.authenticator",
            "device.read",
            "device.read",
            false,
        ),
        (
            "test.device",
            "voyd.auth.authenticator.get",
            "device.read",
            false,
        ),
        (
            "test.device",
            "device.read",
            "voyd.auth.client.invoke",
            false,
        ),
        ("test.delegated", "device.read", "device.read", false),
        ("test.device", "device.read", "device.read", true),
    ] {
        let sync = Function {
            kind: Kind::Sync,
            function_name: "inspect".into(),
            capabilities: vec![],
            operations: vec![],
            ..function(effect, installed)
        };
        let contract = Contract {
            abi_version: 1,
            package_name: "test-device".into(),
            interfaces: vec![],
            functions: vec![function(effect, installed), sync.clone()],
        };
        let adapter = Adapter::checked(contract, |f| {
            let calls = called.clone();
            if f.kind == Kind::Sync {
                return Some(Handler::Sync(Box::new(move |_| {
                    calls.set(calls.get() + 1);
                    Ok(Value::Null)
                })));
            }
            Some(Handler::Async(Box::new(move |_| {
                calls.set(calls.get() + 1);
                Box::pin(async { Ok(Value::Null) })
            })))
        })?;
        let mut registry = Registry::default();
        registry.install(adapter, &[id])?;
        let mut startup = Grants::default();
        let mut delegated = Grants::default();
        if effect == "test.delegated" {
            delegated.grant_sync("voyd.auth.authenticator.get", |_| Ok(Value::Null))?;
        }
        registry.grant(
            &mut startup.adapters,
            id,
            AdapterGrant {
                capabilities: &[effect.into()],
                delegated,
                ..Default::default()
            },
        )?;
        let invoke = |grants: &Grants| -> Result<()> {
            let access = grants.adapters.scoped(grants.request_scope);
            let Asynchronous::Host(callback) = access.asynchronous(&function(effect, expected))?
            else {
                panic!("Expected linked provider")
            };
            drop(callback(vec![]));
            Ok(())
        };
        called.set(0);
        invoke(&startup)?;
        assert_eq!(called.get(), 1);
        let result = invoke(&startup.for_request());
        assert_eq!(result.is_ok(), allowed, "{effect} {installed} {expected}");
        assert_eq!(called.get(), if allowed { 2 } else { 1 });
        // Sync methods have no capability row, but even an otherwise
        // innocuous method must reject a delegated client-only grant.
        let invoke_sync = |grants: &Grants| -> Result<()> {
            let Synchronous::Host(callback) = grants.adapters.synchronous::<()>(&sync)? else {
                panic!("Expected linked provider")
            };
            callback(vec![])?;
            Ok(())
        };
        called.set(0);
        invoke_sync(&startup)?;
        let result = invoke_sync(&startup.for_request());
        let sync_allowed = effect != "test.delegated";
        assert_eq!(result.is_ok(), sync_allowed);
        assert_eq!(called.get(), if sync_allowed { 2 } else { 1 });
    }
    Ok(())
}
