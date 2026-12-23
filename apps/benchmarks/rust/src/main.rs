mod ray;
mod server;

use std::{env, fs, path::Path, time::Instant};

fn main() {
    let args: Vec<_> = env::args().collect();
    if args[1] == "server" {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(server::serve());
        return;
    }
    let width: usize = args[2].parse().unwrap();
    let height = args[3].parse().unwrap();
    let frames: usize = args[4].parse().unwrap();
    let out = Path::new(&args[5]);
    for i in 0..frames {
        let start = Instant::now();
        let pixels = ray::render(width, height, i % 2);
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        fs::write(out.join(format!("{i}.rgb")), pixels).unwrap();
        println!("{elapsed}");
    }
}
