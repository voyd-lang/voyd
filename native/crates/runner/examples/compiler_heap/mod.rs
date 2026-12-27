//! Rebuilding the compiler keeps syntax and semantic data for the whole
//! project live. Starting the copying collector near its working set avoids
//! repeatedly tracing the same graph while growing the heap.
use clap::Args;
use voyd_runner::{Collection, Program};

#[derive(Args)]
pub struct CompilerHeap {
    /// Initial GC heap in MiB. Defaults to 256 for self-builds and 0
    /// (Wasmtime's default) for user projects.
    #[arg(long, value_parser = clap::value_parser!(u32).range(0..=4096))]
    heap_mib: Option<u32>,
}

impl CompilerHeap {
    pub fn initial_mib(&self, self_build: bool) -> u32 {
        self.heap_mib.unwrap_or(if self_build { 256 } else { 0 })
    }

    pub fn compile(&self, wasm: &[u8], self_build: bool) -> anyhow::Result<Program> {
        let bytes = u64::from(self.initial_mib(self_build)) << 20;
        Program::compile_with_initial_heap(wasm, Collection::Copying, bytes)
    }
}
