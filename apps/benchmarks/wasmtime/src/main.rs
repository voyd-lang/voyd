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
        "scalar" if args.len() == 5 || args.len() == 6 => scalar(&args[1..])?,
        _ => anyhow::bail!("expected assemble, http, scalar or engine"),
    }
    Ok(())
}

// Direct scalar kernels share the same Wasm binary and invocation count
// with V8. A separate, single-invocation probe exports allocation counts.
fn scalar(args: &[String]) -> Result<()> {
    let engine = engine("copying")?;
    let module = Module::from_file(&engine, &args[0])?;
    let mut store = Store::new(&engine, ());
    // An optional Wasm-to-Wasm driver supplies deterministic replies.
    // The application still owns every allocation counter.
    let (instance, entry) = if let Some(path) = args.get(4) {
        instantiate(&mut store, &module, &Module::from_file(&engine, path)?)?
    } else {
        let app = Instance::new(&mut store, &module, &[])?;
        (app, app)
    };
    let exec = entry.get_typed_func::<i32, i32>(&mut store, &args[1])?;
    let n = args[2].parse::<i32>()?;
    let mut samples = vec![];
    let mut sums = vec![];
    for _ in 0..args[3].parse::<usize>()? {
        let start = Instant::now();
        let sum = exec.call(&mut store, n)?;
        samples.push(start.elapsed().as_secs_f64() * 1e6);
        sums.push(sum);
    }
    let mut counts = serde_json::json!({});
    for export in module.exports() {
        if let Some(key) = export.name().strip_prefix('@')
            && let Some(counter) = instance.get_global(&mut store, export.name())
        {
            counts[key] = serde_json::json!(counter.get(&mut store).unwrap_i64());
        }
    }
    println!(
        "{}",
        serde_json::json!({"us":samples, "sums":sums, "counts":counts, "peakKiB":peak_kib(), "heapCapacity": store.gc_heap_capacity()})
    );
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
    bench_accounts::resources().0
}
