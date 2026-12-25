mod compiler;
mod gc;

use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{hint::black_box, time::Instant};
use voyd_image::host::{Grants, Runtime};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let target = std::env::args().nth(1).unwrap();
    #[cfg(feature = "compiler")]
    if target == "precompile" {
        // Match voyd-image's build script. Keep Cargo, linking and disk I/O
        // out of the cost of translating and serializing one Wasm module.
        use std::io::Read;
        use voyd_image::host::{Collection, Program};
        let mut wasm = Vec::new();
        std::io::stdin().read_to_end(&mut wasm)?;
        let mut times = Vec::new();
        let mut bytes = 0;
        for _ in 0..7 {
            let start = Instant::now();
            let (image, _) = Program::precompile(&wasm, Collection::default())?;
            times.push(start.elapsed().as_secs_f64() * 1000.);
            bytes = image.len();
        }
        println!("{}", json!({"times":times, "bytes":bytes}));
        return Ok(());
    }
    let input: Value = serde_json::from_reader(std::io::stdin().lock())?;
    let sources: Vec<&str> = input["sources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let schedule: Vec<[usize; 2]> = serde_json::from_value(input["schedule"].clone())?;
    let mut samples = Vec::new();
    let mut setup_ms = None;
    let mut profile = None;
    if target == "rust" {
        for [index, stage] in schedule {
            let source = black_box(sources[index]);
            let start = Instant::now();
            let value = black_box(compiler::run(source, stage));
            samples.push((start.elapsed().as_secs_f64() * 1000., value));
        }
    } else {
        let mode = if cfg!(feature = "aot") {
            "native"
        } else {
            "jit"
        };
        ensure!(target == mode);
        let start = Instant::now();
        let runtime = Runtime::new(voyd_image::program()?.instantiate()?);
        setup_ms = Some(start.elapsed().as_secs_f64() * 1000.);
        for source in sources {
            runtime
                .run("load", &[source.into()], Grants::default(), None)
                .await?;
        }
        let trace_from = input["traceFrom"].as_u64();
        for (i, [index, stage]) in schedule.into_iter().enumerate() {
            if trace_from == Some(i as u64) {
                gc::start();
            }
            let args = [index.into(), stage.into()];
            let grants = Grants::default();
            let start = Instant::now();
            let value = runtime.run("run", &args, grants, None).await?;
            let elapsed = start.elapsed();
            samples.push((
                elapsed.as_secs_f64() * 1000.,
                value.as_i64().unwrap().try_into()?,
            ));
        }
        if let Some(skip) = trace_from {
            let measured = &samples[skip as usize..];
            let elapsed: f64 = measured.iter().map(|s| s.0).sum();
            profile = Some(gc::finish(
                elapsed,
                measured.len(),
                runtime.turn(|m| Ok(m.heap_capacity()))?,
            ));
        }
    }
    println!(
        "{}",
        json!({"samples": samples, "setupMs":setup_ms, "profile":profile})
    );
    Ok(())
}
