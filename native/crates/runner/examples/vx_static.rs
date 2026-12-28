//! Wasmtime half of tests/performance/scripts/vx-static.mjs.
use anyhow::{Result, ensure};
use clap::Parser;
use serde::Serialize;
use serde_json::Value;
use std::{fs, io, time::Instant};
use voyd_runner::{Collection, Grants, Program, Runtime};

#[derive(Parser)]
struct Options {
    #[arg(allow_negative_numbers = true)]
    size: i32,
    samples: usize,
    #[arg(required = true, num_args = 2..)]
    modules: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    compile_ms: f64,
    first_ms: f64,
    instantiate_ms: Vec<f64>,
    samples: Vec<f64>,
    html: Value,
    heap_bytes: usize,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let opts = Options::parse();
    ensure!(
        opts.modules.len().is_multiple_of(2),
        "expected path and mode pairs"
    );
    let args = [Value::from(opts.size)];
    let mut programs = Vec::new();
    let mut reports = Vec::new();
    for [path, mode] in opts.modules.as_chunks::<2>().0 {
        let wasm = fs::read(path)?;
        let mut grants = Grants::default();
        if mode == "vx" {
            voyd_web::grant_vx_renderer(&mut grants)?;
        } else {
            ensure!(mode == "pure");
        }
        let start = Instant::now();
        programs.push((Program::compile(&wasm, Collection::default())?, grants));
        reports.push(Report {
            compile_ms: start.elapsed().as_secs_f64() * 1000.0,
            first_ms: 0.0,
            instantiate_ms: Vec::new(),
            samples: Vec::new(),
            html: Value::Null,
            heap_bytes: 0,
        });
    }
    for round in 0..3 + opts.samples {
        for offset in 0..programs.len() {
            let index = (round + offset) % programs.len();
            let (program, grants) = &programs[index];
            let row = &mut reports[index];
            let start = Instant::now();
            let app = Runtime::new(program.instantiate()?);
            let instantiate_ms = start.elapsed().as_secs_f64() * 1000.0;
            let html = app.run("main", &args, grants.clone(), None).await?;
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            if round == 0 {
                row.first_ms = ms;
                row.html = html;
                row.heap_bytes = app.turn(|m| Ok(m.heap_capacity()))?;
            } else {
                ensure!(row.html == html);
            }
            if round >= 3 {
                row.samples.push(ms);
                row.instantiate_ms.push(instantiate_ms);
            }
        }
    }
    serde_json::to_writer(io::stdout().lock(), &reports)?;
    Ok(())
}
