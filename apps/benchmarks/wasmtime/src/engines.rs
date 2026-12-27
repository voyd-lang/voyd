use super::*;
use serde_json::json;

pub fn run(args: &[String]) -> Result<()> {
    let dir = Path::new(&args[0]);
    if matches!(args[2].as_str(), "cart" | "json") {
        return crate::guest::replay(dir, &args[1], &args[2..]);
    }
    let ray = args[2] == "ray";
    let jit = ray && args[1] == "copying-jit";
    let engine = engine(if jit { "copying" } else { &args[1] })?;
    // Use the same compilation path for the application and its bridge.
    // Both are ready before the first frame starts.
    let load = |name: &str| {
        let path = dir.join(format!("{name}.wasm"));
        if !jit {
            return compile(&engine, &path);
        }
        let bytes = std::fs::read(path)?;
        let start = Instant::now();
        let module = Module::new(&engine, &bytes)?;
        let compile_ms = start.elapsed().as_secs_f64() * 1000.;
        Ok((module, json!({"wasm":bytes.len(),"compileMs":compile_ms})))
    };
    let input = if ray { "ray" } else { "kernels" };
    let bridge = if ray { "ray" } else { "engine" };
    let (module, stats) = load(input)?;
    let (helper, helper_stats) = load(&format!("{bridge}-bridge"))?;
    let mut store = Store::new(&engine, ());
    let start = Instant::now();
    let (instance, adapter) = instantiate(&mut store, &module, &helper)?;
    let init_ms = start.elapsed().as_secs_f64() * 1000.;
    let mut report = json!({"module":stats,"bridge":helper_stats,"initMs":init_ms});
    if ray {
        frames(&mut store, adapter, &args[3..])?;
    } else {
        let name = &args[2];
        let n = args[3].parse::<i32>()?;
        let count = args[4].parse::<usize>()?;
        let batches = args[5].parse::<usize>()?;
        let first = adapter.get_typed_func::<i32, i32>(&mut store, "start")?;
        let next = adapter.get_typed_func::<i32, i32>(&mut store, "next")?;
        let exec = match name.as_str() {
            "foreign" => first,
            "local" => adapter.get_typed_func::<i32, i32>(&mut store, name)?,
            _ => instance.get_typed_func::<i32, i32>(&mut store, name)?,
        };
        let mut times = vec![];
        let mut sums = vec![];
        for _ in 0..batches {
            let mut sum = 0i64;
            let started = Instant::now();
            for i in 0..count {
                let arg = n + (i % 2) as i32;
                let mut value = exec.call(&mut store, arg)?;
                if name == "foreign" {
                    for index in 0..arg {
                        ensure!(value == index, "wrong effect argument");
                        value = next.call(&mut store, value + 1)?;
                    }
                    value = -1 - value;
                }
                sum += i64::from(value);
            }
            times.push(started.elapsed().as_secs_f64() * 1e9 / count as f64);
            sums.push(sum);
        }
        report["ns"] = json!(times);
        report["sums"] = json!(sums);
    }
    report["peakKiB"] = json!(peak_kib());
    report["heapCapacity"] = json!(store.gc_heap_capacity());
    if ray {
        std::fs::write(
            dir.join(format!("ray-{}.json", args[1])),
            report.to_string(),
        )?
    } else {
        println!("{report}")
    }
    Ok(())
}

fn frames(store: &mut Store<()>, adapter: Instance, args: &[String]) -> Result<()> {
    let w = args[0].parse::<i32>()?;
    let h = args[1].parse::<i32>()?;
    let frames = args[2].parse::<usize>()?;
    let output = Path::new(&args[3]);
    let render = adapter.get_typed_func::<(i32, i32, i32), ()>(&mut *store, "render")?;
    let copy = adapter.get_typed_func::<(), i32>(&mut *store, "copy")?;
    let mem = adapter.get_memory(&mut *store, "memory").unwrap();
    for i in 0..frames {
        let start = Instant::now();
        render.call(&mut *store, (w, h, (i % 2) as i32))?;
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        let size = copy.call(&mut *store, ())?;
        ensure!(size == w * h * 3);
        std::fs::write(
            output.join(format!("{i}.rgb")),
            &mem.data(&*store)[..size as usize],
        )?;
        println!("{elapsed}");
    }
    Ok(())
}
