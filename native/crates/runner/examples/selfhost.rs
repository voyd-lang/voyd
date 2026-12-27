//! Verify a self-hosted stage or use it to compile a project without Node.
//! Run from the repository root after producing the bootstrap artifacts.
use anyhow::{Context, Result, ensure};
use clap::Parser;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use voyd_abi::data;
use voyd_runner::{Grants, Runtime};

mod compiler_heap;

#[derive(Parser)]
#[command(about = "Reproduce the compiler, or compile a project with --entry and --out")]
struct Options {
    #[command(flatten)]
    heap: compiler_heap::CompilerHeap,
    /// Trusted compiler with runtime.wasm in the same directory.
    #[arg(default_value = "build/selfhost/stage3.wasm")]
    stage: PathBuf,
    /// Build this source file instead of verifying the compiler.
    #[arg(long, requires = "out")]
    entry: Option<PathBuf>,
    /// New Wasm file to create after a successful build.
    #[arg(long, requires = "entry")]
    out: Option<PathBuf>,
    /// Source root, defaults to the entry's directory.
    #[arg(long, requires = "entry")]
    root: Option<PathBuf>,
    /// Map a package name to its source root. Can be repeated.
    #[arg(long = "package", value_name = "NAME=PATH", requires = "entry")]
    packages: Vec<String>,
    /// Optimize the generated module.
    #[arg(long, requires = "entry")]
    opt: bool,
    /// Compile the entry's Voyd tests.
    #[arg(long, requires = "entry")]
    include_tests: bool,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let opts = Options::parse();
    let compiler = fs::read(&opts.stage).with_context(|| opts.stage.display().to_string())?;
    let runtime = fs::read(opts.stage.with_file_name("runtime.wasm"))?;
    let runtime = Value::String(data::base64(&runtime));
    let program = opts.heap.compile(&compiler, opts.entry.is_none())?;
    let host = Runtime::new(program.instantiate()?);
    if let (Some(entry), Some(out)) = (&opts.entry, &opts.out) {
        let (request, grants) = project(&opts, entry)?;
        let result = host
            .run(
                "compile_project",
                &[request, runtime, Value::Bool(false)],
                grants,
                None,
            )
            .await?;
        let output = wasm(&result["output"])?;
        let mut file = fs::File::create_new(out).with_context(|| out.display().to_string())?;
        file.write_all(&output)?;
        println!("Wrote {} ({} bytes)", out.display(), output.len());
        return Ok(());
    }

    // The closed self-build has no capabilities, including source reads.
    let mut files = Vec::new();
    read_sources(
        Path::new("packages/compiler/selfhost/src"),
        "/src",
        &mut files,
    )?;
    let request = json!({
        "entry": "/src/compiler.voyd", "root": "/src", "files": files,
        "packages": [], "include_tests": false, "optimize": true,
    });
    let result = host
        .run("compile", &[request, runtime], Grants::default(), None)
        .await?;
    let output = wasm(&result)?;
    ensure!(output == compiler, "Wasmtime produced a different compiler");
    println!("Wasmtime reproduced the compiler ({} bytes)", output.len());
    Ok(())
}

fn wasm(output: &Value) -> Result<Vec<u8>> {
    ensure!(output["success"] == true, "{}", output["diagnostics"]);
    data::bytes(&output["wasm"], "$.wasm")
}

fn read_sources(dir: &Path, root: &str, files: &mut Vec<Value>) -> Result<()> {
    let mut entries = fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(|item| item.file_name());
    for entry in entries {
        let file = format!("{root}/{}", entry.file_name().to_string_lossy());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            // Match compilerSources(). The runtime builder is a separate
            // program, supplied here as the already assembled object.
            if file == "/src/runtime" {
                continue;
            }
            read_sources(&entry.path(), &file, files)?;
        } else if kind.is_file() && file.ends_with(".voyd") {
            files.push(json!({"file":file, "source":fs::read_to_string(entry.path())?}));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Lookup {
    module: String,
    package_name: String,
    path: String,
}

fn project(opts: &Options, entry: &Path) -> Result<(Value, Grants)> {
    let entry = entry
        .canonicalize()
        .with_context(|| entry.display().to_string())?;
    ensure!(
        entry.extension().is_some_and(|ext| ext == "voyd"),
        "Expected a .voyd entry"
    );
    let root = match &opts.root {
        Some(dir) => dir.canonicalize()?,
        None => entry.parent().context("Missing source root")?.to_owned(),
    };
    let relative = entry
        .strip_prefix(&root)
        .context("Entry must be inside --root")?;
    let file = format!(
        "/src/{}",
        relative
            .to_str()
            .context("Expected a UTF-8 path")?
            .replace('\\', "/")
    );
    let request = json!({
        "entry": file, "root": "/src", "files": [{"file":file, "source":fs::read_to_string(&entry)?}],
        "packages": [], "include_tests": opts.include_tests, "optimize": opts.opt,
    });
    let mut roots = BTreeMap::from([(String::new(), (root, String::from("/src")))]);
    for mapping in &opts.packages {
        let (name, dir) = mapping
            .split_once('=')
            .context("Expected --package NAME=PATH")?;
        ensure!(
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '-'),
            "Invalid package name"
        );
        let dir = Path::new(dir).canonicalize()?;
        ensure!(dir.is_dir(), "Expected package directory");
        let prior = roots.insert(name.to_owned(), (dir, format!("/pkg/{name}")));
        ensure!(prior.is_none(), "Duplicate package {name}");
    }
    let mut grants = Grants::default();
    grants.grant_sync("voyd.compiler.sources.read", move |args| {
        let lookups: Vec<Lookup> =
            serde_json::from_value(args.into_iter().next().context("Missing lookups")?)?;
        let mut found = Vec::new();
        for item in lookups {
            let Some((root, prefix)) = roots.get(&item.package_name) else {
                continue;
            };
            let Some(stem) = item.path.strip_suffix(".voyd") else {
                continue;
            };
            if stem
                .split('/')
                .any(|part| part.is_empty() || part.contains(['.', '\\', ':', '\0']))
            {
                continue;
            }
            let path = match root.join(&item.path).canonicalize() {
                Ok(path) => path,
                Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            ensure!(
                path.starts_with(root),
                "Source {} escapes its root",
                item.path
            );
            if path == entry || !path.is_file() {
                continue;
            }
            found.push(json!({
                "module":item.module, "file":format!("{prefix}/{}", item.path),
                "source":fs::read_to_string(path)?,
            }));
        }
        Ok(Value::Array(found))
    })?;
    Ok((request, grants))
}
