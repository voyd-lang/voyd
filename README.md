# Voyd

Voyd is a statically typed language for WebAssembly. Functions, closures and data use value semantics. You can lend storage for an update, share identity with a `Ref`, and give a program explicit capabilities for its interactions with the host.

The [compiler is written in Voyd](packages/compiler/IMPLEMENTATION.md) and emits WasmGC modules. Ordinary functions use native Wasm calls. A suspended computation returns an opaque request that a host can resume or cancel. The Node and [native Wasmtime hosts](native/README.md) use the same [Wasm ABI](docs/architecture/wasm-abi.md). A standalone native executable runs without Node.

## Run a program

Use Node 26 with npm 11. Run these commands at the repository root.

```sh
npm ci
node apps/cli/bin/vt.js run example.voyd
```

The [CLI guide](apps/cli/README.md) covers commands and grants. A bare path checks source. Use `run` to execute a function and `serve` to permit an HTTP listener. Both accept Voyd source or compiled Wasm. Commands start with no grants to host operations or adapters.

The [example](example.voyd) returns `42`. On its first run the source CLI builds the compiler if needed. `npm run bootstrap:selfhost` verifies that the compiler rebuilds itself byte for byte. After `npm run build`, `node apps/cli/bin/voyd.js` uses the packaged compiler.

To install this checkout globally after `npm ci`, run

```sh
npm run install:global
voyd --version
vt run example.voyd
```

- `voyd` always uses the installed snapshot. Rerun `npm run install:global` to refresh it.
- `vt` uses the current sources when your working directory is in this checkout or one of its Git worktrees. Run `npm ci` once in each new worktree. The first command that needs the compiler rebuilds it if its inputs changed. Elsewhere, `vt` uses the installed snapshot.

To select a writable npm prefix, use `npm run install:global -- --prefix "$HOME/.local"` and include `$HOME/.local/bin` on your PATH. On POSIX, add `--pin-node` to bind the commands to the current Node executable if Node 26 is unavailable on the destination PATH. Reinstall if you move that executable. Remove the CLI with `npm uninstall -g @voyd-lang/cli`, passing the same `--prefix` if specified.

```voyd
fn distance(a: i32, b: i32) -> i32
  if a > b: a - b else: b - a

pub fn main() -> i32
  distance(8, 50)
```

Use `-o` (or `--opt`) for a release build. For example, `voyd run example.voyd -o` runs the optimized program. The SDK accepts `optimize: true` for the same pipeline.

Run the [small HTTP server](examples/number-server.voyd) with `voyd serve examples/number-server.voyd -o`. In another terminal, `curl http://127.0.0.1:3000/numbers/42` returns `{"value":42,"even":true}`. The [web guide](packages/web/README.md) covers typed request fields, grants and error handling.

With Cargo and Rust 1.97 or newer, run the same server with `voyd serve examples/number-server.voyd -o --runtime native` or build an executable for this machine.

```sh
voyd build examples/number-server.voyd -o --target native --aot --out build/numbers
./build/numbers --serve --port 8000
```

See [native execution and packaging](native/README.md) for grants, precompiled modules and Rust embedding.

[Package adapters](docs/architecture/external-package-adapters.md) let one Voyd API call a shared WebAssembly component, a native Rust crate or a JavaScript provider. Try [Markdown](packages/markdown) on Node or native with the same source and interface grant.

Start [Reading Room](examples/reading-room/README.md) with `npm run example`. Open [localhost](http://127.0.0.1:3000/) and switch libraries. [The application](examples/reading-room/src/main.voyd) has typed GET and POST routes, checked input, recoverable errors, server rendering and a hydrated view. [Its library module](examples/reading-room/src/library.voyd) substitutes two implementations of a trait and keeps a dictionary snapshot.

```sh
node apps/cli/bin/vt.js test examples/reading-room --exact "previewing the last copy keeps the original shelf"
node apps/cli/bin/vt.js test tests/conformance/acceptance/language.voyd --opt
node apps/cli/bin/vt.js run --debug example.voyd
node apps/cli/bin/vt.js inspect example.voyd --ir
node apps/cli/bin/vt.js inspect example.voyd --wat --opt
```

## Build something

Run `node apps/cli/bin/vt.js bootstrap my-project --template console` to create a starter in a new directory. Choose `web-ssr` for an HTTP server, [`vx-ssr`](apps/cli/README.md#serve-interactive-pages) for server-rendered pages with loaders and an API, `vx-spa` for an interactive browser app or [`vx-static`](apps/cli/README.md#build-a-static-site) to generate linked HTML pages at build time. From the starter directory run `npm install`, then `npm test`. Use `--help` for the command's options. The [SDK](packages/sdk/README.md) also accepts in-memory source, exposes typed calls and reports diagnostics at the original source spans.

- [Language reference](packages/reference/docs/language.md) and [quick reference](docs/agent-voyd-quick-reference.md)
- [Build a static blog in Voyd](packages/reference/docs/language.md#build-a-static-blog) with typed HTML and scoped filesystem access
- [Install the VS Code extension or start the language server](docs/editor.md)
- [Run the interactive playground](apps/site/README.md)
- [Standard library](packages/std/README.md), [web](packages/web/README.md), [VX](packages/vx/README.md), [DOM adapter](packages/vx-dom/README.md) and [data formats](docs/architecture/data-interop.md)
- [Compiler boundary](docs/architecture/codegen-semantics-boundary.md), [runtime ABI](docs/architecture/wasm-abi.md) and [design decisions](docs/architecture/decisions/README.md)
- [Test commands and prerequisites](docs/testing/README.md)
- [HTTP server and raytracing benchmarks against JavaScript, Rust, Swift, Java and Go](apps/benchmarks/README.md)
- [Release optimization, measurements and compatibility checks](apps/benchmarks/results/release-performance.md)
- [Mixed HTTP performance with effects, async I/O and JSON](apps/benchmarks/results/mixed-performance.md)
- [Native server measurements on Bunny](apps/benchmarks/results/native-performance.md)
- [Go and Voyd on the mixed server workload](apps/benchmarks/results/go-performance.md)

## Check the checkout

```sh
npm run check
npm run build
npm test
npm run test:acceptance:measure
npm run test:perf
npm run test:distributions
npm run test:browser
```

The default suite includes the acceptance harness, Voyd tests run through the CLI, compiler, SDK, command-line and editor contracts. Run `npm run test:native` separately for the Rust Wasmtime host. The browser command needs Chrome. Set `VOYD_BROWSER` to an alternate executable if necessary. [Testing](docs/testing/README.md) describes isolated lanes and reproducibility.

Host operations need explicit grants. The bundled JavaScript host treats adapters as trusted code. The SDK can enforce deadlines in a disposable worker. Use a separate process with resource limits when you need a memory bound. See the [host guide](packages/js-host/README.md).
