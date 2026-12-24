use anyhow::{Context, Result};
use clap::Parser;
use std::path::PathBuf;
use voyd_runner::{Collection, Options, Program, execute};

#[derive(Parser)]
#[command(about = "Run a portable Voyd Wasm artifact with Wasmtime")]
struct FileOptions {
    /// A compiled .wasm file.
    file: PathBuf,
    /// Allow the entry to register routes and start HTTP.
    #[arg(long)]
    serve: bool,
    #[command(flatten)]
    options: Options,
}
fn main() -> Result<()> {
    let opts = FileOptions::parse();
    let wasm = std::fs::read(&opts.file)
        .with_context(|| format!("Cannot read {}", opts.file.display()))?;
    let program = Program::compile(&wasm, Collection::default())?;
    execute(program, opts.options, opts.serve)
}
