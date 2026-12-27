//! The same loader is available to applications with custom Rust grants.
use anyhow::Result;
use host::Program;
pub use voyd_runner as host;

#[cfg(all(embedded, feature = "aot"))]
pub fn program() -> Result<Program> {
    // SAFETY: build.rs compiled the module with the same pinned Wasmtime
    // and embedded its exact bytes. There is no runtime image input.
    unsafe {
        Program::from_embedded(
            include_bytes!(concat!(env!("OUT_DIR"), "/program.cwasm")),
            include_bytes!(concat!(env!("OUT_DIR"), "/metadata.json")),
            host::Collection::default(),
        )
    }
}

#[cfg(all(embedded, not(feature = "aot"), feature = "compiler"))]
pub fn program() -> Result<Program> {
    Program::compile(
        include_bytes!(concat!(env!("OUT_DIR"), "/program.wasm")),
        host::Collection::default(),
    )
}

#[cfg(not(embedded))]
pub fn program() -> Result<Program> {
    anyhow::bail!(
        "No embedded application. Build with voyd build --target native or set VOYD_APP to the absolute .wasm path"
    )
}

#[cfg(all(embedded, not(any(feature = "aot", feature = "compiler"))))]
compile_error!("Enable compiler or aot to build a native image");
