//! Command support shared by the portable Wasm runner and embedded images.
//! Embedders can supply their own capabilities and Tokio runtime directly.
mod auth;
mod policy;
use anyhow::{Context, Result, ensure};
use clap::Parser;
use serde_json::Value;
use std::{path::PathBuf, process::ExitCode};
pub use voyd_runtime::{Action, Adapter, AdapterGrant, Adapters, Grants, Runtime, VoydExit};
#[cfg(feature = "components")]
pub use voyd_wasmtime::Portable;
pub use voyd_wasmtime::{Collection, Guest, Program};
pub use voyd_web::{Options as WebOptions, Web};

type StorageFactory = fn(Option<&std::path::Path>) -> Result<Box<dyn voyd_storage::Database>>;

/// Linked factories are inert until explicitly selected by a host config
/// and at least one matching grant. Application code cannot register them.
#[derive(Default)]
pub struct Registry {
    adapters: voyd_runtime::Registry,
    storage: std::collections::HashMap<String, StorageFactory>,
}

impl Registry {
    pub fn link_storage(&mut self, package: &str, open: StorageFactory) -> Result<()> {
        ensure!(
            !package.is_empty() && !self.storage.contains_key(package),
            "Duplicate or empty storage provider"
        );
        self.storage.insert(package.to_owned(), open);
        Ok(())
    }
}
impl std::ops::Deref for Registry {
    type Target = voyd_runtime::Registry;
    fn deref(&self) -> &Self::Target {
        &self.adapters
    }
}
impl std::ops::DerefMut for Registry {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.adapters
    }
}

#[derive(Parser)]
#[command(about = "Run the embedded Voyd application")]
pub struct Options {
    /// Public function to invoke.
    #[arg(long, default_value = "main")]
    entry: String,
    /// Arguments as a JSON array.
    #[arg(long, default_value = "[]")]
    args: String,
    /// Report counters for an instrumented program.
    #[arg(long, conflicts_with = "serve")]
    measure: bool,
    /// Allow this invocation to register routes and bind one HTTP listener.
    #[arg(long)]
    serve: bool,
    #[command(flatten)]
    permissions: policy::Permissions,
    /// Listen address for HTTP.
    #[arg(long, requires = "serve", default_value = "127.0.0.1")]
    host: String,
    /// Override the app's port. Use 0 for a free port.
    #[arg(long, requires = "serve")]
    port: Option<u16>,
    /// Serve a browser module for VX hydration.
    #[arg(long, requires = "serve")]
    client: Option<PathBuf>,
    /// Allow request cookies, response headers and redirects by policy.
    #[arg(long, requires = "serve")]
    web: Option<PathBuf>,
    /// Bind an authentication service to HTTP requests.
    #[arg(long, requires = "serve")]
    auth: Option<PathBuf>,
    /// Publish the generated document at /openapi.json.
    #[arg(long, requires = "serve")]
    openapi: bool,
    /// HTTP request body limit in bytes.
    #[arg(long,requires="serve",default_value_t=1024*1024)]
    max_body_bytes: usize,
}

#[cfg(feature = "compiler")]
#[derive(Parser)]
#[command(about = "Run a portable Voyd Wasm artifact with Wasmtime")]
struct FileOptions {
    /// A compiled .wasm file.
    file: PathBuf,
    /// Install one interface from an import-free provider. Grants are separate.
    #[arg(long, value_names = ["INTERFACE", "FILE"], num_args = 2)]
    #[cfg(feature = "components")]
    portable_adapter: Vec<String>,
    #[command(flatten)]
    options: Options,
}
#[cfg(feature = "compiler")]
pub fn file(install: impl FnOnce(&mut Registry) -> Result<()>) -> Result<ExitCode> {
    let opts = FileOptions::parse();
    let wasm = std::fs::read(&opts.file)
        .with_context(|| format!("Cannot read {}", opts.file.display()))?;
    let program = Program::compile(&wasm, Collection::default())?;
    execute_with(program, opts.options, |registry| {
        install(registry)?;
        #[cfg(feature = "components")]
        {
            let mut modules = std::collections::BTreeMap::new();
            for [id, path] in opts.portable_adapter.as_chunks::<2>().0 {
                modules
                    .entry(path)
                    .or_insert_with(Vec::new)
                    .push(id.as_str());
            }
            for (path, ids) in modules {
                let provider = Portable::compile(&std::fs::read(path)?)
                    .with_context(|| format!("Cannot load {path}"))?;
                registry.install(provider.adapter()?, &ids)?;
            }
        }
        Ok(())
    })
}

/// Embedded images accept the same explicit listener and grant options.
pub fn embedded(load: impl FnOnce() -> Result<Program>) -> Result<ExitCode> {
    embedded_with(load, |_| Ok(()))
}

pub fn embedded_with(
    load: impl FnOnce() -> Result<Program>,
    install: impl FnOnce(&mut Registry) -> Result<()>,
) -> Result<ExitCode> {
    let opts = Options::parse();
    execute_with(load()?, opts, install)
}

/// Each CLI invocation owns this process. A separate watchdog thread can
/// stop a non-yielding Wasm loop even while the Tokio thread is blocked.
fn deadline(ms: usize) -> Result<std::sync::mpsc::Sender<()>> {
    let (send, receive) = std::sync::mpsc::channel();
    let end = std::time::Instant::now() + std::time::Duration::from_millis(ms as u64);
    std::thread::Builder::new()
        .name("voyd-deadline".into())
        .spawn(move || {
            if matches!(
                receive.recv_timeout(end.saturating_duration_since(std::time::Instant::now())),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ) {
                eprintln!("Voyd execution exceeded timeoutMs ({ms})");
                std::process::exit(1);
            }
        })?;
    Ok(send)
}

fn execute_with(
    program: Program,
    opts: Options,
    install: impl FnOnce(&mut Registry) -> Result<()>,
) -> Result<ExitCode> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    // A test must finish its body to pass, even when it requests exit(0).
    let is_test = program
        .metadata()
        .tests
        .iter()
        .any(|test| test.entry_name == opts.entry);
    let result = runtime.block_on(async move {
        let mut registry = Registry::default();
        install(&mut registry)?;
        let auth = opts.auth.as_deref().map(auth::read).transpose()?;
        let policy = opts.permissions.resolve(
            &registry,
            opts.serve,
            opts.measure,
            auth.as_ref().map(auth::Config::path),
        )?;
        registry.check(program.metadata())?;
        let grants = policy.run;
        if opts.measure {
            ensure!(
                program.metadata().instrument,
                "Expected an instrumented Voyd program"
            );
        }
        let _watchdog = policy.deadline.map(deadline).transpose()?;
        let args: Vec<Value> =
            serde_json::from_str(&opts.args).context("--args expects a JSON array")?;
        let web = if opts.serve {
            let request = policy.request;
            let client = opts.client.map(std::fs::read).transpose()?.map(Into::into);
            let web: voyd_web::WebPolicy = opts
                .web
                .as_deref()
                .map(policy::read_object)
                .transpose()?
                .unwrap_or_default();
            web.validate()?;
            let auth = auth.map(auth::Config::open).transpose()?;
            Some(Web::new(WebOptions {
                host: opts.host,
                port: opts.port,
                client,
                request,
                request_grants: None,
                auth,
                web,
                max_body_bytes: opts.max_body_bytes,
                expose_openapi: opts.openapi,
                listening: Box::new(|addr| println!("Listening on http://{addr}")),
            }))
        } else {
            None
        };
        let app = Runtime::new(program.instantiate()?);
        let run = app.run(&opts.entry, &args, grants, web.clone().map(|svc| svc as _));
        tokio::pin!(run);
        let value = tokio::select! {
            result = &mut run => result?,
            stopped = shutdown() => {
                stopped?;
                let Some(server) = web.as_ref().filter(|s| s.address().is_some()) else {
                    return Ok(());
                };
                // Returning from serve lets the entry perform its cleanup.
                // A second signal cancels even that continuation.
                server.stop();
                tokio::select! {
                    result = &mut run => result?,
                    stop = shutdown() => return stop,
                }
            }
        };
        if let Some(server) = web {
            ensure!(
                server.address().is_some(),
                "Web app exited before calling serve"
            );
        }
        if opts.measure {
            let mut report = app.turn(Guest::metrics)?;
            report["value"] = value;
            println!("{}", voyd_abi::data::json_text(&report)?);
            return Ok(());
        }
        match value {
            Value::Null => {}
            Value::String(s) => println!("{s}"),
            other => println!("{}", voyd_abi::data::json_text(&other)?),
        }
        Ok(())
    });
    match result {
        Ok(()) => Ok(ExitCode::SUCCESS),
        Err(error) if is_test => Err(error),
        Err(error) => match error.downcast::<VoydExit>() {
            Ok(VoydExit(code)) => Ok(ExitCode::from(code as u8)),
            Err(error) => Err(error),
        },
    }
}

async fn shutdown() -> Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate())?;
        tokio::select! {
            interrupt=tokio::signal::ctrl_c()=>interrupt?,
            _=term.recv()=>{},
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await?;
    Ok(())
}
