//! Command support shared by the portable Wasm runner and embedded images.
//! Embedders can supply their own capabilities and Tokio runtime directly.
use anyhow::{Context, Result, ensure};
use clap::Parser;
use serde_json::Value;
use std::path::PathBuf;
pub use voyd_runtime::{Action, Adapter, Adapters, Grants, Registry, Runtime};
#[cfg(feature = "components")]
pub use voyd_wasmtime::Portable;
pub use voyd_wasmtime::{Collection, Guest, Program};
pub use voyd_web::{Options as WebOptions, Web};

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
    #[arg(long)]
    measure: bool,
    /// Grant stdout to the entry.
    #[arg(long)]
    allow_output: bool,
    /// Grant line input to the entry.
    #[arg(long)]
    allow_input: bool,
    /// Grant the clock to the entry.
    #[arg(long)]
    allow_time: bool,
    /// Grant a linked interface to the entry.
    #[arg(long)]
    allow_adapter: Vec<String>,
    /// Permit an adapter capability at the entry.
    #[arg(long)]
    allow_capability: Vec<String>,
    /// Grant a linked interface to HTTP handlers.
    #[arg(long)]
    request_adapter: Vec<String>,
    /// Permit an adapter capability in HTTP handlers.
    #[arg(long)]
    request_capability: Vec<String>,
    /// Listen address for HTTP.
    #[arg(long, default_value = "127.0.0.1")]
    host: String,
    /// Override the app's port. Use 0 for a free port.
    #[arg(long)]
    port: Option<u16>,
    /// Serve a browser module for VX hydration.
    #[arg(long)]
    client: Option<PathBuf>,
    /// Disable the OpenAPI endpoint.
    #[arg(long)]
    no_openapi: bool,
    /// HTTP request body limit in bytes.
    #[arg(long,default_value_t=1024*1024)]
    max_body_bytes: usize,
    /// Grant stdout to request handlers.
    #[arg(long)]
    request_output: bool,
    /// Grant the clock to request handlers.
    #[arg(long)]
    request_time: bool,
}

#[cfg(feature = "compiler")]
#[derive(Parser)]
#[command(about = "Run a portable Voyd Wasm artifact with Wasmtime")]
struct FileOptions {
    /// A compiled .wasm file.
    file: PathBuf,
    /// Allow the entry to register routes and start HTTP.
    #[arg(long)]
    serve: bool,
    /// Install one interface from an import-free provider. Grants are separate.
    #[arg(long, value_names = ["INTERFACE", "FILE"], num_args = 2)]
    #[cfg(feature = "components")]
    portable_adapter: Vec<String>,
    #[command(flatten)]
    options: Options,
}
#[cfg(feature = "compiler")]
pub fn file(install: impl FnOnce(&mut Registry) -> Result<()>) -> Result<()> {
    let opts = FileOptions::parse();
    let wasm = std::fs::read(&opts.file)
        .with_context(|| format!("Cannot read {}", opts.file.display()))?;
    let program = Program::compile(&wasm, Collection::default())?;
    execute_with(program, opts.options, opts.serve, |registry| {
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

/// Embedded programs with an HttpServer entry are themselves server
/// executables. The general file runner requires an explicit listener grant.
pub fn embedded(load: impl FnOnce() -> Result<Program>) -> Result<()> {
    embedded_with(load, |_| Ok(()))
}

pub fn embedded_with(
    load: impl FnOnce() -> Result<Program>,
    install: impl FnOnce(&mut Registry) -> Result<()>,
) -> Result<()> {
    let opts = Options::parse();
    let program = load()?;
    let serve = program
        .metadata()
        .entry(&opts.entry)?
        .effects
        .iter()
        .any(|id| id == "pkg::web::HttpServer");
    execute_with(program, opts, serve, install)
}

pub fn execute(program: Program, opts: Options, serve: bool) -> Result<()> {
    execute_with(program, opts, serve, |_| Ok(()))
}

fn execute_with(
    program: Program,
    opts: Options,
    serve: bool,
    install: impl FnOnce(&mut Registry) -> Result<()>,
) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async move {
        let mut registry = Registry::default();
        install(&mut registry)?;
        registry.check(program.metadata())?;
        let mut grants = Grants::default();
        grants.adapters = registry.grant(&opts.allow_adapter, &opts.allow_capability)?;
        if opts.allow_output {
            if opts.measure {
                grants.write_to(std::io::stderr())?
            } else {
                grants.output()?
            }
        }
        if opts.allow_input {
            grants.input()?;
        }
        if opts.allow_time {
            grants.clock()?;
        }
        let args: Vec<Value> =
            serde_json::from_str(&opts.args).context("--args expects a JSON array")?;
        let web = if serve {
            let mut request = Grants::default();
            request.adapters = registry.grant(&opts.request_adapter, &opts.request_capability)?;
            if opts.request_output {
                request.output()?;
            }
            if opts.request_time {
                request.clock()?;
            }
            let client = opts.client.map(std::fs::read).transpose()?.map(Into::into);
            Some(Web::new(WebOptions {
                host: opts.host,
                port: opts.port,
                client,
                request,
                max_body_bytes: opts.max_body_bytes,
                expose_openapi: !opts.no_openapi,
                listening: Box::new(|addr| println!("Listening on http://{addr}")),
            }))
        } else {
            ensure!(
                opts.port.is_none()
                    && opts.client.is_none()
                    && opts.request_adapter.is_empty()
                    && opts.request_capability.is_empty()
                    && !opts.request_output
                    && !opts.request_time,
                "Listener options require an HTTP server"
            );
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
    })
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
