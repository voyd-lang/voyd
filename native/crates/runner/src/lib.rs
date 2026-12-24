//! Command support shared by the portable Wasm runner and embedded images.
//! Embedders can supply their own capabilities and Tokio runtime directly.
use anyhow::{Context, Result, ensure};
use clap::Parser;
use serde_json::Value;
use std::path::PathBuf;
pub use voyd_runtime::{Action, Adapter, Adapters, Grants, Registry, Runtime};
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

/// Embedded programs with an HttpServer entry are themselves server
/// executables. The general file runner requires an explicit listener grant.
pub fn embedded(load: impl FnOnce() -> Result<Program>) -> Result<()> {
    let opts = Options::parse();
    let program = load()?;
    let serve = program
        .metadata()
        .entry(&opts.entry)?
        .effects
        .iter()
        .any(|id| id == "pkg::web::HttpServer");
    execute(program, opts, serve)
}

pub fn execute(program: Program, opts: Options, serve: bool) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async move {
        let mut grants = Grants::default();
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
