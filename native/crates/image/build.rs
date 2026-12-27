//! Build only from portable Wasm. The build machine compiles even when the
//! deployed target contains only Wasmtime's runtime.
use std::{env, fs, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo::rerun-if-env-changed=VOYD_APP");
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rustc-check-cfg=cfg(embedded)");
    let Some(app) = env::var_os("VOYD_APP") else {
        return Ok(());
    };
    let path = PathBuf::from(app).canonicalize()?;
    if path
        .as_os_str()
        .as_encoded_bytes()
        .iter()
        .any(|c| matches!(c, b'\r' | b'\n'))
    {
        return Err("Invalid source path".into());
    }
    println!("cargo::rerun-if-changed={}", path.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let wasm = fs::read(path)?;
    #[cfg(feature = "aot")]
    {
        use voyd_wasmtime::{Collection, Program};
        if env::var("HOST")? != env::var("TARGET")? {
            return Err("AOT images must be built on the target platform".into());
        }
        let (image, metadata) = Program::precompile(&wasm, Collection::default())?;
        fs::write(out.join("program.cwasm"), image)?;
        fs::write(out.join("metadata.json"), metadata)?;
    }
    #[cfg(not(feature = "aot"))]
    fs::write(out.join("program.wasm"), wasm)?;
    println!("cargo::rustc-cfg=embedded");
    Ok(())
}
