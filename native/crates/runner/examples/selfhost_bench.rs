//! Wasmtime half of scripts/selfhost/benchmark.mjs. Read the same closed
//! compiler request as V8 and check every output against the fixed point.
use anyhow::{Result, ensure};
use clap::Parser;
use serde::Serialize;
use serde_json::Value;
use std::{fs, io, path::PathBuf, time::Instant};
use voyd_abi::data;
use voyd_runner::{Grants, Runtime};

mod compiler_heap;

#[derive(Parser)]
struct Options {
    #[command(flatten)]
    heap: compiler_heap::CompilerHeap,
    stage: PathBuf,
    warmup: usize,
    samples: usize,
    #[arg(required = true)]
    modules: Vec<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Timings {
    initial_heap_mib: u32,
    final_heap_bytes: usize,
    compile_ms: f64,
    warmup_ms: Vec<f64>,
    samples_ms: Vec<f64>,
    instantiate_ms: Vec<f64>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let opts = Options::parse();
    let expected = fs::read(&opts.stage)?;
    let runtime = fs::read(opts.stage.with_file_name("runtime.wasm"))?;
    let request: Value = serde_json::from_reader(io::stdin().lock())?;
    let input = [request, Value::String(data::base64(&runtime))];
    let mut programs = Vec::new();
    let mut timings = Vec::new();
    for path in opts.modules {
        let bytes = fs::read(path)?;
        let start = Instant::now();
        programs.push(opts.heap.compile(&bytes, true)?);
        timings.push(Timings {
            initial_heap_mib: opts.heap.initial_mib(true),
            final_heap_bytes: 0,
            compile_ms: millis(start),
            warmup_ms: Vec::new(),
            samples_ms: Vec::new(),
            instantiate_ms: Vec::new(),
        });
    }
    for round in 0..opts.warmup + opts.samples {
        for i in 0..programs.len() {
            let index = (round + i) % programs.len();
            let row = &mut timings[index];
            let start = Instant::now();
            let host = Runtime::new(programs[index].instantiate()?);
            let instantiated = millis(start);
            let result = host.run("compile", &input, Grants::default(), None).await?;
            ensure!(result["success"] == true, "{}", result["diagnostics"]);
            let wasm = data::bytes(&result["wasm"], "$.wasm")?;
            let elapsed = millis(start);
            row.final_heap_bytes = host.turn(|m| Ok(m.heap_capacity()))?;
            ensure!(
                wasm == expected,
                "Compiler {index} failed to reproduce stage 3"
            );
            if round < opts.warmup {
                row.warmup_ms.push(elapsed);
            } else {
                row.instantiate_ms.push(instantiated);
                row.samples_ms.push(elapsed);
            }
        }
    }
    serde_json::to_writer(io::stdout().lock(), &timings)?;
    Ok(())
}

fn millis(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}
