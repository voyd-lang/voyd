# Native Voyd with Wasmtime

Use the same Voyd application on Node, in a Rust host or as a standalone executable. All three use the compiler's WasmGC output and the [Voyd ABI](../docs/architecture/wasm-abi.md). A native executable embeds Wasmtime, the app and its host services. Running that executable needs neither Node nor Cargo.

## Quick start

Install the [CLI](../README.md#run-a-program) with Node 26. For native builds, put Cargo, Rust 1.97 or newer and a working system linker on PATH. The first build downloads locked crates and compiles Wasmtime. You can use `node apps/cli/bin/vt.js` in place of `voyd` from a checkout.

From the repository root, run the [number server](../examples/number-server.voyd).

```sh
voyd serve examples/number-server.voyd -o --runtime native
```

In a second terminal, try `curl http://127.0.0.1:3000/numbers/42`. Expect `{"value":42,"even":true}`. Stop with Ctrl+C. Build the same program for deployment and run it on another port.

```sh
voyd build examples/number-server.voyd -o --target native --aot --out build/numbers
./build/numbers --serve --port 8000
```

For an asynchronous JSON example use [the total handler](../packages/web/README.md#typed-json-across-a-suspension). Save it as `server.voyd` and run the commands below. The timer is granted to each request. In another terminal, the curl example in the web guide should return `{"total":36}`.

```sh
voyd build server.voyd -o --target native --aot --out build/orders
./build/orders --serve --request-grant time.sleep
```

## Compile sources in Wasmtime

After [bootstrapping the compiler](../packages/compiler/IMPLEMENTATION.md#reproduce-the-compiler), use the [Rust compiler host](crates/runner/examples/selfhost.rs) directly from the repository root. Running it without flags verifies a closed self-build with no grants. For a project, pass a source file and a new output path.

```sh
cargo run --locked --release --manifest-path native/Cargo.toml -p voyd-runner --example selfhost -- \
  --entry examples/reading-room/src/main.voyd --out build/reading-room.wasm --opt
```

The example runs the Voyd compiler inside Wasmtime. It defaults to `build/selfhost/stage3.wasm` and reads `runtime.wasm` beside it. It grants access to requested sources under the entry directory or `--root` and any explicit `--package NAME=PATH` mappings. Neither compilation nor execution needs Node after bootstrap.

## Choosing an artifact

| Command | Artifact or execution | Runtime requirements |
| --- | --- | --- |
| `voyd run example.voyd --runtime native` | Compile, then run the selected entry | CLI and native runner |
| `voyd test src --runtime native` | Run the selected Voyd tests in isolated native processes | CLI and native runner |
| `voyd serve src -o --runtime native` | Compile, then give the app an HTTP listener | CLI and native runner |
| `voyd build src -o --target wasm` | Portable `build/main.wasm` for a `main.voyd` entry | A compatible Voyd host |
| `voyd build src -o --target native` | Executable containing portable Wasm and Cranelift | Target OS and architecture, compiles Wasm on startup |
| `voyd build src -o --target native --aot` | Executable containing locally precompiled code | Compatible OS, architecture and CPU features |

`-o` selects release optimization in the Voyd compiler. `--out` sets the file path. `--aot` moves Cranelift compilation to build time and drops the compiler from the deployed process. Build on a machine compatible with the deployment machines. The AOT build rejects cross-compilation. For a portable deployment, distribute the `.wasm` file and choose the host at its destination.

To run one precompiled app on either host, start one of these servers at a time.

```sh
voyd build examples/number-server.voyd -o --out build/numbers.wasm
voyd serve build/numbers.wasm --runtime node
voyd serve build/numbers.wasm --runtime native
```

For a function, use `voyd run build/main.wasm --runtime native`. Select a public function with `--entry` and supply a JSON argument array with `--args`. For example, use `--entry plus --args '[8]'` for a one-argument function named `plus`. The wire representation uses decimal strings for 64-bit integers and canonical base64 for bytes. Use `voyd run example.voyd --measure --runtime native` for instrumented output.

### Running without the CLI

The reusable file runner accepts portable Wasm. From a checkout, build it once.

```sh
cargo build --locked --release --manifest-path native/Cargo.toml -p voyd-runner
native/target/release/voyd-native build/numbers.wasm --serve --port 8000
```

The native CLI builds its runner on demand. Set `VOYD_NATIVE_RUNNER` to the absolute path of an existing compatible runner to skip that build for runs, tests and servers with no linked Rust providers. Native executable builds and registry builds with Rust crates still need Cargo. In a checkout, Cargo uses `native/target` for shared work. An installed CLI uses `$XDG_CACHE_HOME/voyd/native`, falling back to `~/.cache/voyd/native`, with a separate cache per bundled source revision. Each build has a private directory for its output. Successful builds copy the program to a staging file before renaming it to the requested path.

### Package adapters

The [package adapter guide](../docs/architecture/external-package-adapters.md) shows how to build a portable provider or link a Rust provider directly. The same Voyd import works on both targets. For example, install `@voyd-lang/markdown` and use the [Markdown program](../packages/markdown/README.md#run-a-program).

```sh
voyd run main.voyd --runtime native --grant adapter:voyd:markdown/renderer@2
voyd build main.voyd --target native --aot --include-adapter voyd:markdown/renderer@2
./build/main --grant adapter:voyd:markdown/renderer@2
```

For a standalone executable, select trusted packages at build time with repeatable `--include-adapter` flags. The CLI resolves the provider from installed package metadata. It prefers the `native` crate and otherwise uses the `portable` WebAssembly component. A JavaScript-only provider requires Node. Applications that consume a file directly through `voyd-native` can supply `--portable-adapter <interface> <file>` once per interface.

The CLI generates a small Cargo workspace containing the selected registry. It keys that workspace by the linkage source, provider paths and host lockfile. Each registry has a distinct Cargo package identity so cached build script outputs cannot collide between registries. Cargo tracks changes in the actual crate sources and embedded module files. Resolution starts from the host lockfile and adds provider dependencies, consulting the local registry first. The final build uses the resulting lockfile with `--locked`. Review provider crates and their dependencies before including them. Cargo build scripts can run during compilation.

JIT images embed component bytes. AOT images precompile each portable component with the same local Wasmtime as the app. The image enables component support only when a selected provider needs it. The Wasmtime host checks the declared WIT signatures before installation, uses an isolated store per effectful invocation and a reusable store for pure calls and binds typed WasmGC conversions at the call site. Direct Rust providers continue to use their host callbacks. The shipped program needs neither the original npm packages nor a JavaScript runtime. Linking an adapter registers its factory. The executable initializes it only when a grant selects its interface and any provider pin matches. Entry and request permissions remain separate.

### Grants and HTTP behavior

- Use `voyd serve` on the CLI and `--serve` on the file runner or a standalone executable. Declaring `HttpServer` alone never grants a listener.
- Use `--grant output`, `--grant input` or `--grant time.sleep` for startup. Request handlers have separate `--request-grant` flags. A request cannot read process stdin. The [CLI guide](../apps/cli/README.md) describes the same JSON grants files and limits used by standalone programs.
- The listener defaults to `127.0.0.1` and uses the port requested by the app. `--host` and `--port` override them. Use `--port 0` to choose a free port. `--max-body-bytes` defaults to 1 MiB. `--openapi` publishes the otherwise private OpenAPI document. `--client path/to/client.js` serves an explicit browser module for [VX hydration](../packages/vx-dom/README.md).
- Request bodies, parameters, headers, return types, status and OpenAPI follow the [web package](../packages/web/README.md). A client disconnect cancels the pending guest request and drops its host future. A signal stops the listener, cancels outstanding requests and lets code after `serve` run. A second signal can interrupt cleanup. Cancellation is cooperative. Code in a long synchronous Wasm turn must yield before other requests can progress.
- Select a complete JSON policy with `--grants grants.json#build`. The standalone runner uses the same [profile rules](../apps/cli/README.md#named-profiles) as the CLI. Rust embedders can install `Grants::clock` for readings, `Grants::sleep` for delays or `Grants::time` for both.
- On Unix, [scoped file access](../apps/cli/README.md#scoped-file-access) works with the same `--grant fs.read_dir:content` and `--grant 'fs.read_file:content/*.md'` flags on the CLI, runner and standalone executable. Use `fs.read:content` for listing and reading immediate children, or `'fs.read:content/**'` for the tree. File changes use independent `fs.remove_file`, `fs.remove_dir` and `fs.rename` grants. Both rename operands must be regular file names under the same granted directory.
- Use `--grant external:<interface>::<method>` for one pure method. Use `--grants` to approve the capabilities of an effectful method. A failure inside a request returns a generic 500 and logs the cause locally.

### Embedding package providers

For a generated Rust provider crate named `text_provider`, the following code installs one interface and grants it to an entry. Run it before calling `Runtime::run`. Use `AdapterGrant.functions` to restrict the selection, `capabilities` to approve effectful methods and `delegated` for operations available to the selected portable methods.

```rust
use voyd_runner::{Adapter, AdapterGrant, Grants, Program, Registry};

fn text_grants(program: &Program) -> anyhow::Result<Grants> {
    let provider = text_provider::adapter();
    let adapter = Adapter::new(provider.contract, provider.sync, provider.asynchronous)?;
    let mut registry = Registry::default();
    registry.install(adapter, &["example:text/format@1"])?;
    registry.check(program.metadata())?;
    let mut grants = Grants::default();
    registry.grant(&mut grants.adapters, "example:text/format@1", AdapterGrant::default())?;
    Ok(grants)
}
```

For an import-free Wasm provider replace the first two lines of the function with `let adapter = voyd_runner::Portable::compile(bytes)?.adapter()?;` using a compiler-enabled runner. A separate `registry.grant` call can populate the request grants in `WebOptions`. Use `Registry::link` for a factory that should wait for a grant before initialization. Call `registry.check` after resolving those grants to verify the loaded providers.

Standard error, structured logs and exit each need their own grant. The file runner and standalone images accept `--grant stderr`, `--grant log --log-level warn` and `--grant process.exit`. Log filtering defaults to `info`. Request handlers cannot receive an exit grant.

## Embedding application services

`Grants::output()` and `Grants::stderr()` select separate streams. To route structured logs yourself, install `grant_sync("voyd.std.log.write", ...)` and read the first argument’s `level.$variant` and `message`. `Grants::exit()` lets a task cancel its run and drain cleanup. Catch the resulting `VoydExit(code)` by downcasting the error from `Runtime::run`. Only the executable maps that code to an OS status.

Give the app a stable operation ID in Voyd and install the handler under that ID in the host. `Grants::grant_sync` returns in the same turn. `Grants::grant` owns an asynchronous operation until it completes or is dropped. `Grants::control` also allows a host to end a public run. Arguments and ordinary replies use checked wire values represented as `serde_json::Value`. Do blocking I/O on an appropriate worker, outside the guest turn.

The [mixed server](../apps/benchmarks/voyd/requests.voyd) uses three application operations. Its [Rust executable](../apps/benchmarks/native/src/main.rs) supplies a rate table, positional file reads and an HTTP client. Its [Node equivalent](../apps/benchmarks/requests/start.mjs) grants the same IDs. All seven routes and all the pricing logic still come from Voyd. Building the Voyd source alone with the stock CLI does not supply those application services.

This Rust host lets the mixed app serve `/effect/42?zone=3`. The caller supplies portable Wasm bytes and a vector of rates. Other account operations require their own grants. The crate needs `voyd-runner` from [the native workspace](crates/runner/Cargo.toml), `anyhow`, `serde_json` and Tokio with `rt` and `macros`.

```rust
use anyhow::{Context, Result};
use serde_json::Value;
use voyd_runner::{Collection, Grants, Program, Runtime, Web, WebOptions};

async fn serve(wasm: &[u8], rates: Vec<i32>) -> Result<()> {
    let program = Program::compile(wasm, Collection::default())?;
    let app = Runtime::new(program.instantiate()?);
    let mut request = Grants::default();
    request.grant_sync("bench.customer.memory", move |args| {
        let [id] = args.as_slice() else { anyhow::bail!("Expected one customer") };
        let index = usize::try_from(id.as_u64().context("Expected customer id")?)?;
        let rate = rates.get(index).context("Unknown customer")?;
        Ok(Value::from(*rate))
    })?;
    let web = Web::new(WebOptions {
        request,
        listening: Box::new(|addr| println!("Listening on http://{addr}")),
        ..WebOptions::default()
    });
    app.run("main", &[], Grants::default(), Some(web)).await?;
    Ok(())
}
```

Run that future on a Tokio runtime with I/O and timers enabled. An embedder can retain a clone of `web` and call `stop()` from another local future. To embed the application at build time, depend on `voyd-image` with default features off and feature `aot`. Set `VOYD_APP` to the absolute portable Wasm path during `cargo build --release` and use `voyd_image::program()?` in place of `Program::compile`. The [benchmark manifest](../apps/benchmarks/native/Cargo.toml) shows both build modes.

### Storage and authentication

The web crate and runtime do not depend on the authentication adapters. Select the runner feature `auth-adapters` to enable [typed password, token, OTP, WebAuthn and OIDC adapters](crates/auth-adapters/src/lib.rs). The CLI selects the feature when needed. If you set `VOYD_NATIVE_RUNNER`, build that runner with `--features auth-adapters` to grant these operations. Grant individual operations or groups at launch. For example, a password-only program can run with `--grant auth.password` and no storage configuration. Only OIDC uses request-local navigation grants. The guest controls persistence, proof consumption, sessions and admission.

Use the [CLI configuration](../apps/cli/README.md) for a server, or embed the [storage provider](crates/storage/src/lib.rs) and [web host](crates/web/src/lib.rs) directly. Choose an explicit [web policy](../packages/web/README.md#credential-permissions) for credentials. Node and native LMDB environments use different file formats. Allocate a separate directory for each host. See [storage and authentication](../docs/architecture/storage-and-auth.md) for the application boundary.

## Implementation boundaries

```text
Voyd source + pkg::web
    |
    | compiler, optional -o
    v
portable WasmGC + voyd.2
    |
    +-- Node / V8 ---- js-host ------ SDK HTTP + JS grants
    |
    +-- Wasmtime ----- voyd-wasmtime
                           |
                        Machine
                           |
                      voyd-runtime -- voyd-web + Rust grants
```

- [voyd-abi](crates/abi) reads metadata and defines the data and scalar layouts. [The generator](../scripts/native/abi.mjs) uses the TypeScript ABI, Wasm signatures and VX policy to produce Rust declarations. After changing those sources, run `node scripts/native/abi.mjs` and review the generated files.
- [voyd-wasmtime](crates/wasmtime) owns the engine, store, typed calls and WasmGC roots. A turn ends before an asynchronous wait. Captures, pending continuations and guest values that survive that turn retain owned roots in the originating instance. The default collector is copying. Embedders may choose deferred reference counting at compile time.
- [voyd-runtime](crates/runtime) drives the engine through `Machine`. It knows about completion, suspension, resumption, forking and cancellation. Frame layout stays private to the engine, so a future stack-switching implementation can replace that part independently. There is no JSPI dependency.
- [voyd-web](crates/web) grants the registration primitives to the entry. It validates the actual registered closures and uses the optional scalar and resumable callback exports when available. Other handlers use the ordinary closure ABI. Typed JSON, status, OpenAPI and VX use the same route metadata. Native JSON decoding runs in the host. The experimental generated Wasm JSON codecs stay in the benchmark.
- [voyd-runner](crates/runner) supplies common startup, grants and signal handling. [voyd-image](crates/image) embeds portable Wasm or generates code during the Cargo build. Only output from the pinned Wasmtime build is embedded for deserialization. There is no command that accepts arbitrary serialized machine code.

One HTTP/1.1 listener owns a long-lived instance on a single Tokio thread. In-flight requests can overlap during I/O and share captured `Ref` state. Each invocation owns its task group, including child results, cancellation and outstanding operations. A child failure the application never observes fails its attached group. There is no transparent replication of application state across cores. Use process isolation for hard limits or untrusted workloads.

When binding a request handler, the host asks Wasmtime for at least 256 KiB of total GC heap capacity. This leaves room for temporary objects alongside long-lived captures. The reservation is best effort, shared across handlers in that instance, and leaves larger heaps alone.

See [the native benchmark report](../apps/benchmarks/results/native-performance.md) for throughput and memory, [testing](../docs/testing/README.md) for the cross-host checks and [the decision log](../docs/architecture/decisions/hosts.md#wasmtime) for tradeoffs.
