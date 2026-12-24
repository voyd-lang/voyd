mod engines;
mod guest;
mod http;
mod pricing;
use anyhow::{Result, ensure};
use std::{path::Path, time::Instant};
use wasmtime::{Collector, Config, Engine, Instance, Module, Store};

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let Some(action) = args.first() else {
        anyhow::bail!("expected a benchmark subcommand")
    };
    match action.as_str() {
        "assemble" if args.len() == 3 => std::fs::write(&args[2], wat::parse_file(&args[1])?)?,
        "http" if args.len() == 5 || args.len() == 6 => http::run(&args[1..])?,
        "engine" if args.len() >= 7 => engines::run(&args[1..])?,
        _ => anyhow::bail!("expected assemble, http or engine"),
    }
    Ok(())
}

fn engine(collector: &str) -> Result<Engine> {
    let mut config = Config::new();
    config
        .wasm_gc(true)
        .wasm_function_references(true)
        .wasm_tail_call(true)
        .collector(match collector {
            "copying" => Collector::Copying,
            "drc" => Collector::DeferredReferenceCounting,
            "null" => Collector::Null,
            _ => anyhow::bail!("unknown collector"),
        });
    Ok(Engine::new(&config)?)
}

// Reload only the artifact we just created with the same engine. Never
// deserialize an externally supplied native-code file.
fn compile(engine: &Engine, path: &Path) -> Result<(Module, serde_json::Value)> {
    let bytes = std::fs::read(path)?;
    let start = Instant::now();
    let aot = engine.precompile_module(&bytes)?;
    let compile_ms = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    // SAFETY: aot came directly from this engine, above.
    let module = unsafe { Module::deserialize(engine, &aot)? };
    Ok((
        module,
        serde_json::json!({"wasm":bytes.len(),"aot":aot.len(),"compileMs":compile_ms,"loadMs":start.elapsed().as_secs_f64()*1000.}),
    ))
}

fn instantiate(
    store: &mut Store<()>,
    app: &Module,
    bridge: &Module,
) -> Result<(Instance, Instance)> {
    let app = Instance::new(&mut *store, app, &[])?;
    let mut linker = wasmtime::Linker::new(store.engine());
    linker.instance(&mut *store, "voyd", app)?;
    Ok((app, linker.instantiate(store, bridge)?))
}

fn peak_kib() -> u64 {
    resources().0
}

fn resources() -> (u64, u64) {
    // SAFETY: getrusage initializes the supplied struct on success.
    let mut data = std::mem::MaybeUninit::uninit();
    unsafe {
        if libc::getrusage(libc::RUSAGE_SELF, data.as_mut_ptr()) != 0 {
            return (0, 0);
        }
        let usage = data.assume_init();
        let micros = |v: libc::timeval| v.tv_sec as u64 * 1_000_000 + v.tv_usec as u64;
        let bytes = usage.ru_maxrss as u64;
        let peak = if cfg!(target_os = "macos") {
            bytes / 1024
        } else {
            bytes
        };
        (peak, micros(usage.ru_utime) + micros(usage.ru_stime))
    }
}
