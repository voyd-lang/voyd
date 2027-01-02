//! The file runner and standalone applications accept the same explicit
//! permissions. The TS CLI forwards a narrowed file of exact method grants.
mod filesystem;
mod wire;

use crate::Registry;
use anyhow::{Context, Result, ensure};
use clap::{Args, ValueEnum};
use serde::de::{MapAccess, Visitor, value::MapAccessDeserializer};
use serde::{Deserialize, Deserializer};
use std::{
    collections::{HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
};
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};
use voyd_runtime::{AdapterGrant, Grants, StandardGrant, standard_grant};
use wire::{ExecutionLimits, Grant, Policy, Request, Selection};

#[derive(Args)]
pub struct Permissions {
    /// Grant a standard operation or group (e.g. time.clock, time.sleep, fs.read:articles,
    /// fs.read_file:articles/*.md, fs:dist/**), adapter:<id> or external:<id>::<method>.
    #[arg(long)]
    grant: Vec<String>,
    /// Select a memory, LMDB or linked package provider for explicit storage grants.
    #[arg(long)]
    storage: Option<PathBuf>,
    /// Private adapter keys and protocol endpoints. Never implies a grant.
    #[arg(long)]
    auth_adapters: Option<PathBuf>,
    /// Minimum severity for granted logs.
    #[arg(long, value_enum, default_value = "info")]
    log_level: LogLevel,
    /// Grant access only to HTTP callbacks.
    #[arg(long, requires = "serve")]
    request_grant: Vec<String>,
    /// Explicit JSON grants and limits file or file#profile.
    #[arg(long, conflicts_with_all=["grant","request_grant","max_tasks","max_output_bytes","timeout_ms","request_max_tasks","request_max_output_bytes"])]
    grants: Option<PathBuf>,
    /// Cumulative child and detached tasks per run.
    #[arg(long)]
    max_tasks: Option<usize>,
    /// Output and log message budget in UTF-8 bytes.
    #[arg(long)]
    max_output_bytes: Option<usize>,
    /// Hard deadline for a single invocation in milliseconds.
    #[arg(long, conflicts_with = "serve")]
    timeout_ms: Option<usize>,
    /// Cumulative child and detached tasks per request.
    #[arg(long, requires = "serve")]
    request_max_tasks: Option<usize>,
    /// Output and log message budget per request in UTF-8 bytes.
    #[arg(long, requires = "serve")]
    request_max_output_bytes: Option<usize>,
}

// Serde also accepts positional arrays for structs. Require an object at
// each record boundary, preserving duplicate keys for serde to reject.
fn object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    struct Object<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a policy object")
        }
        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }
    d.deserialize_map(Object(std::marker::PhantomData))
}

fn optional_object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    object(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profiles {
    #[serde(deserialize_with = "named_policies")]
    profiles: HashMap<String, Policy>,
}

fn named_policies<'de, D: Deserializer<'de>>(d: D) -> Result<HashMap<String, Policy>, D::Error> {
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct NamedPolicy(#[serde(deserialize_with = "object")] Policy);

    struct Names;
    impl<'de> Visitor<'de> for Names {
        type Value = HashMap<String, Policy>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("named grant profiles")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut policies = HashMap::new();
            while let Some(name) = map.next_key::<String>()? {
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    || policies.contains_key(&name)
                {
                    return Err(serde::de::Error::custom(format!(
                        "Invalid or duplicate profile name {name}"
                    )));
                }
                policies.insert(name, map.next_value::<NamedPolicy>()?.0);
            }
            Ok(policies)
        }
    }
    d.deserialize_map(Names)
}

fn parse(bytes: &[u8], profile: Option<&str>) -> Result<Policy> {
    let mut reader = serde_json::Deserializer::from_slice(bytes);
    let policy = if let Some(name) = profile {
        let mut file: Profiles = object(&mut reader)?;
        file.profiles
            .remove(name)
            .with_context(|| format!("Unknown grants profile {name}"))?
    } else {
        object(&mut reader)?
    };
    reader.end()?;
    Ok(policy)
}

struct LimitRule {
    name: &'static str,
    value: Option<usize>,
    bounds: std::ops::RangeInclusive<u64>,
    http: bool,
}

impl ExecutionLimits {
    fn validate(&self, http: bool) -> Result<()> {
        for rule in self.rules() {
            let Some(value) = rule.value else { continue };
            ensure!(
                !http || rule.http,
                "Execution limit {} is unsupported on an HTTP listener or request",
                rule.name
            );
            ensure!(
                rule.bounds.contains(&(value as u64)),
                "Invalid execution limit {}",
                rule.name
            );
        }
        Ok(())
    }
}

// Distinguish an omitted field from null. In particular, a null function
// list must never expand to every approved method.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

pub(crate) fn read_object<T: serde::de::DeserializeOwned>(file: &Path) -> Result<T> {
    let bytes = std::fs::read(file).with_context(|| format!("Cannot read {}", file.display()))?;
    let mut reader = serde_json::Deserializer::from_slice(&bytes);
    let config = object(&mut reader)?;
    reader.end()?;
    Ok(config)
}

fn open_storage(registry: &Registry, file: &Path) -> Result<voyd_storage::Storage> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Config {
        provider: String,
        namespace: String,
        collections: Vec<String>,
        #[serde(default, deserialize_with = "present")]
        path: Option<PathBuf>,
    }
    let Config {
        provider,
        namespace,
        collections,
        path,
    } = read_object(file)?;
    match (provider.as_str(), path) {
        ("memory", None) => voyd_storage::Storage::memory(&namespace, &collections),
        ("lmdb", Some(path)) if !path.as_os_str().is_empty() => {
            let root = file.parent().context("Expected a storage file")?;
            let path = root.join(path);
            voyd_storage::Storage::lmdb(&path, &namespace, &collections)
        }
        (name, path) if name.starts_with("package:") => {
            let open = registry
                .storage
                .get(&name[8..])
                .context("Missing storage adapter. Rebuild with --include-storage <package>")?;
            ensure!(
                path.as_ref().is_none_or(
                    |p| !p.as_os_str().is_empty() && !p.to_string_lossy().contains('\0')
                ),
                "Invalid storage path"
            );
            let root = std::path::absolute(file.parent().context("Expected a storage file")?)?;
            let path = path.map(|p| root.join(p));
            voyd_storage::Storage::custom(&namespace, &collections, || open(path.as_deref()))
        }
        _ => anyhow::bail!(
            "Use provider 'memory' without a path, 'lmdb' with a database path, or package:<name>"
        ),
    }
}

pub struct Execution {
    pub run: Grants,
    pub request: Grants,
    pub request_grants: Option<voyd_web::RequestGrants>,
    pub deadline: Option<usize>,
}

impl Permissions {
    pub fn resolve(self, registry: &Registry, serve: bool, measure: bool) -> Result<Execution> {
        let policy = if let Some(file) = self.grants {
            let selector = file.to_str().context("Expected file[#profile]")?;
            let (path, profile) = selector
                .split_once('#')
                .map_or((selector, None), |(path, name)| (path, Some(name)));
            parse(
                &std::fs::read(path).with_context(|| format!("Cannot read {path}"))?,
                profile,
            )
            .context("Invalid grants file")?
        } else {
            Policy {
                grants: Some(self.grant.into_iter().map(Grant::Name).collect()),
                limits: Some(ExecutionLimits {
                    max_tasks: self.max_tasks,
                    max_output_bytes: self.max_output_bytes,
                    timeout_ms: self.timeout_ms,
                }),
                request: serve.then(|| Request {
                    grants: Some(self.request_grant.into_iter().map(Grant::Name).collect()),
                    limits: Some(ExecutionLimits {
                        max_tasks: self.request_max_tasks,
                        max_output_bytes: self.request_max_output_bytes,
                        timeout_ms: None,
                    }),
                }),
            }
        };
        let (run, request) = policy.validate(serve)?;
        let mut host = Host {
            registry,
            measure,
            standard: Grants::default(),
            log_level: self.log_level,
            storage_file: self.storage,
            storage: None,
            #[cfg(feature = "auth-adapters")]
            request_operations: Vec::new(),
            #[cfg(feature = "auth-adapters")]
            adapters: voyd_auth_adapters::Adapters::new(
                self.auth_adapters
                    .as_deref()
                    .map(read_object)
                    .transpose()
                    .map_err(|_| anyhow::anyhow!("Invalid auth adapter configuration"))?,
            )?,
        };
        Ok(Execution {
            deadline: run.limits.timeout_ms,
            run: host.scope(run, false)?,
            request: host.scope(request, true)?,
            #[cfg(feature = "auth-adapters")]
            request_grants: host.adapters.request_grants(host.request_operations)?,
            #[cfg(not(feature = "auth-adapters"))]
            request_grants: None,
        })
    }
}

impl Policy {
    fn validate(self, serve: bool) -> Result<(Scope, Scope)> {
        ensure!(
            serve || self.request.is_none(),
            "Request grants require --serve"
        );
        let request = self.request.unwrap_or_default();
        let limits = self.limits.unwrap_or_default();
        let request_limits = request.limits.unwrap_or_default();
        limits.validate(serve)?;
        request_limits.validate(true)?;
        Ok((
            Scope::validate(self.grants.unwrap_or_default(), limits, false)?,
            Scope::validate(request.grants.unwrap_or_default(), request_limits, true)?,
        ))
    }
}

struct Permission {
    grant: &'static StandardGrant,
    directory: Option<String>,
}

type Operations = Vec<Permission>;

struct Scope {
    operations: Operations,
    selections: Vec<Binding>,
    limits: ExecutionLimits,
}

struct Binding {
    adapter: String,
    functions: Option<Vec<String>>,
    provider: Option<String>,
    capabilities: Vec<String>,
    grants: Operations,
}

impl Scope {
    fn validate(items: Vec<Grant>, limits: ExecutionLimits, request: bool) -> Result<Self> {
        let mut names = vec![];
        let mut selections = vec![];
        for item in items {
            let selection = match item {
                Grant::Name(name) => {
                    let Some(selection) = Selection::shorthand(&name) else {
                        names.push(name);
                        continue;
                    };
                    selection
                }
                Grant::Select(selection) => selection,
            };
            selections.push(selection.validate(request)?);
        }
        Ok(Self {
            operations: operations(names, request, false)?,
            selections,
            limits,
        })
    }
}

impl Selection {
    fn validate(self, request: bool) -> Result<Binding> {
        let (adapter, functions, provider, capabilities, grants) = match self {
            Self::External {
                external,
                provider,
                capabilities,
                grants,
            } => {
                let (id, method) = external
                    .split_once("::")
                    .context("Expected external:<id>::<method>")?;
                ensure!(!method.contains("::"), "Invalid external method");
                (
                    id.to_owned(),
                    Some(vec![method.to_owned()]),
                    provider,
                    capabilities,
                    grants,
                )
            }
            Self::Adapter {
                adapter,
                provider,
                functions,
                capabilities,
                grants,
            } => {
                ensure!(!adapter.contains("::"), "Expected an adapter interface");
                (adapter, functions, provider, capabilities, grants)
            }
        };
        if let Some(ids) = &functions {
            ensure!(!ids.is_empty(), "Expected at least one function");
            ensure!(unique(ids), "Duplicate function");
        }
        let capabilities = capabilities.unwrap_or_default();
        ensure!(unique(&capabilities), "Duplicate capability");
        for key in capabilities
            .iter()
            .chain(provider.iter())
            .chain(std::iter::once(&adapter))
            .chain(functions.iter().flatten())
        {
            ensure!(
                !key.is_empty()
                    && !key.chars().any(|c| matches!(
                        c.general_category_group(),
                        GeneralCategoryGroup::Separator | GeneralCategoryGroup::Other
                    )),
                "Invalid grant ID"
            );
        }
        Ok(Binding {
            adapter,
            functions,
            provider,
            capabilities,
            grants: operations(grants.unwrap_or_default(), request, true)?,
        })
    }
}

fn unique(ids: &[String]) -> bool {
    ids.iter().collect::<HashSet<_>>().len() == ids.len()
}

fn operations(names: Vec<String>, request: bool, delegated: bool) -> Result<Operations> {
    let mut seen = HashSet::new();
    let mut permissions = Vec::new();
    for name in names {
        let (alias, scope) = name
            .split_once(':')
            .map_or((name.as_str(), None), |(alias, path)| (alias, Some(path)));
        let grant = standard_grant(alias).with_context(|| format!("Unknown host grant {name}"))?;
        if grant
            .operations
            .iter()
            .any(|id| id.starts_with("voyd.auth.oidc."))
        {
            ensure!(
                request && !delegated,
                "OIDC operations require direct request grants"
            );
        }
        if grant.directory {
            ensure!(
                !request && !delegated,
                "Filesystem grants are only available directly to the program"
            );
            let scope = scope.with_context(|| format!("Expected {alias}:<relative-path>"))?;
            for id in &grant.operations {
                let pattern = filesystem::pattern(id, scope, !grant.capabilities.is_empty())?;
                ensure!(
                    seen.insert((id, Some(pattern.clone()))),
                    "Duplicate operation grant for {id}:{pattern}"
                );
                permissions.push(Permission {
                    grant: standard_grant(id).context("Unknown filesystem operation")?,
                    directory: Some(pattern),
                });
            }
        } else {
            ensure!(scope.is_none(), "Unknown host grant {name}");
            ensure!(
                !request || grant.request,
                "HTTP requests cannot read process stdin or exit the program"
            );
            for id in &grant.operations {
                ensure!(
                    seen.insert((id, None)),
                    "Duplicate operation grant for {id}"
                );
            }
            permissions.push(Permission {
                grant,
                directory: None,
            });
        }
    }
    Ok(permissions)
}

#[derive(Clone, Copy, ValueEnum, PartialEq, Eq, PartialOrd, Ord)]
enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

fn logger(grants: &mut Grants, minimum: LogLevel) -> Result<()> {
    use serde_json::Value;
    grants.grant_sync("voyd.std.log.write", move |args| {
        let entry = args.first().context("Expected log entry")?;
        let (level, label) = match entry["level"]["$variant"].as_str() {
            Some("Debug") => (LogLevel::Debug, "debug"),
            Some("Info") => (LogLevel::Info, "info"),
            Some("Warning") => (LogLevel::Warn, "warn"),
            Some("Error") => (LogLevel::Error, "error"),
            _ => anyhow::bail!("Invalid log level"),
        };
        if level >= minimum {
            let message = entry["message"].as_str().context("Expected log message")?;
            writeln!(std::io::stderr().lock(), "[{label}] {message}")?;
        }
        Ok(Value::Null)
    })
}

struct Host<'a> {
    log_level: LogLevel,
    registry: &'a Registry,
    standard: Grants,
    measure: bool,
    storage_file: Option<PathBuf>,
    storage: Option<voyd_storage::Storage>,
    #[cfg(feature = "auth-adapters")]
    request_operations: Vec<String>,
    #[cfg(feature = "auth-adapters")]
    adapters: voyd_auth_adapters::Adapters,
}

impl Host<'_> {
    fn scope(&mut self, scope: Scope, request: bool) -> Result<Grants> {
        let mut access = Grants::default();
        access.request_scope = request;
        access.max_tasks = scope.limits.max_tasks;
        access.max_output_bytes = scope.limits.max_output_bytes;
        self.install(&mut access, scope.operations)?;
        for binding in scope.selections {
            let mut delegated = Grants::default();
            delegated.request_scope = request;
            delegated.delegated = true;
            let mut capabilities = binding.capabilities;
            for Permission { grant, .. } in &binding.grants {
                capabilities.extend(grant.capabilities.iter().cloned());
            }
            self.install(&mut delegated, binding.grants)?;
            self.registry.grant(
                &mut access.adapters,
                &binding.adapter,
                AdapterGrant {
                    provider: binding.provider.as_deref(),
                    functions: binding.functions.as_deref(),
                    capabilities: &capabilities,
                    delegated,
                },
            )?;
        }
        Ok(access)
    }

    fn install(&mut self, target: &mut Grants, grants: Operations) -> Result<()> {
        let mut directories = HashMap::new();
        for Permission { grant, directory } in grants {
            if let Some(root) = directory {
                directories
                    .entry(grant.id.as_str())
                    .or_insert_with(HashSet::new)
                    .insert(root);
                continue;
            }
            for id in &grant.operations {
                #[cfg(feature = "auth-adapters")]
                if id.starts_with("voyd.auth.oidc.") {
                    self.request_operations.push(id.to_owned());
                    continue;
                }
                if !self.standard.has(id) {
                    match id.as_str() {
                        "voyd.std.input.read_line" => self.standard.input()?,
                        "voyd.std.input.read_bytes" => self.standard.input_bytes()?,
                        "voyd.std.output.write_bytes" if self.measure => {
                            self.standard.write_bytes_to(std::io::stderr())?
                        }
                        "voyd.std.output.write_bytes" => self.standard.output_bytes()?,
                        "voyd.std.output.write" if self.measure => {
                            self.standard.write_to(std::io::stderr())?
                        }
                        "voyd.std.output.write" => self.standard.output()?,
                        "voyd.std.stderr.write" => self.standard.stderr()?,
                        "voyd.std.log.write" => logger(&mut self.standard, self.log_level)?,
                        "voyd.std.process.exit" => self.standard.exit()?,
                        "voyd.std.time.sleep" => self.standard.sleep()?,
                        "voyd.std.time.monotonic_now" | "voyd.std.time.system_now" => {
                            self.standard.clock()?
                        }
                        op if op.starts_with("voyd.std.storage.") => {
                            if self.storage.is_none() {
                                let file = self
                                    .storage_file
                                    .as_deref()
                                    .context("Storage grants require --storage <file>")?;
                                self.storage = Some(open_storage(self.registry, file)?);
                            }
                            self.storage
                                .as_ref()
                                .unwrap()
                                .install(&mut self.standard, op)?;
                        }
                        #[cfg(feature = "auth-adapters")]
                        op if op.starts_with("voyd.auth.") => {
                            self.adapters.install(&mut self.standard, op)?
                        }
                        #[cfg(not(feature = "auth-adapters"))]
                        op if op.starts_with("voyd.auth.") => {
                            anyhow::bail!("Rebuild this host with the auth-adapters feature")
                        }
                        _ => anyhow::bail!("Unknown standard operation {id}"),
                    }
                }
                target.grant_from(&self.standard, id)?;
            }
        }
        for (id, roots) in directories {
            filesystem::install(target, id, roots)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn ids(operations: Operations) -> Vec<String> {
        operations
            .into_iter()
            .map(|Permission { grant, directory }| match directory {
                Some(root) => format!("{}:{root}", grant.id),
                None => grant.id.clone(),
            })
            .collect()
    }

    fn snapshot(scope: Scope) -> Value {
        let selections: Vec<_> = scope
            .selections
            .into_iter()
            .map(|binding| {
                let mut value = json!({
                    "adapter": binding.adapter,
                    "capabilities": binding.capabilities,
                    "grants": ids(binding.grants),
                });
                if let Some(functions) = binding.functions {
                    value["functions"] = json!(functions);
                }
                if let Some(provider) = binding.provider {
                    value["provider"] = json!(provider);
                }
                value
            })
            .collect();
        json!({
            "operations": ids(scope.operations),
            "selections": selections,
            "limits": scope.limits,
        })
    }

    #[test]
    fn shared_cli_policies() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../apps/cli/fixtures/grant-policies.json");
        let cases: Vec<Value> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let source = case["source"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| case["policy"].to_string());
            let serve = case["serve"] == true;
            let actual = parse(source.as_bytes(), case["profile"].as_str())
                .and_then(|policy| policy.validate(serve));
            let expected = case.get("expected").unwrap();
            if expected.is_null() {
                assert!(actual.is_err(), "Expected rejection for {name}");
                continue;
            }
            let (run, request) = actual.unwrap_or_else(|err| panic!("{name}: {err:#}"));
            let mut result = snapshot(run);
            result["request"] = snapshot(request);
            assert_eq!(&result, expected, "{name}");
        }
    }
}
