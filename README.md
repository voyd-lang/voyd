# Voyd

Voyd is a statically typed language for WebAssembly. Functions, closures and data use value semantics. You can lend storage for an update, share identity with a `Ref`, and give a program explicit capabilities for its interactions with the host.

The compiler uses Binaryen to build WasmGC modules. Ordinary functions use native Wasm calls. A suspended computation returns an opaque request that a host can resume or cancel. The Node and [native Wasmtime hosts](docs/rewrite/native.md) use the same [Wasm ABI](docs/rewrite/abi.md). A standalone native executable runs without Node.

## Run a program

Use Node 26 with npm 11. Run these commands at the repository root.

```sh
npm ci
node apps/cli/bin/vt.js --run example.voyd
```

The [example](example.voyd) returns `42`. The source CLI runs the TypeScript compiler directly. After `npm run build`, `node apps/cli/bin/voyd.js` uses the compiled distribution.

To install this checkout globally after `npm ci`, run

```sh
npm run install:global
voyd --version
vt --run example.voyd
```

Both commands use the same bundled compiler, host and standard library. The install is independent of the checkout. Rerun it to pick up changes. To select a writable npm prefix, use `npm run install:global -- --prefix "$HOME/.local"` and include `$HOME/.local/bin` on your PATH. On POSIX, add `--pin-node` to bind the commands to the current Node executable if Node 26 is unavailable on the destination PATH. Reinstall if you move that executable. Remove the CLI with `npm uninstall -g @voyd-lang/cli`, passing the same `--prefix` if specified.

```voyd
fn distance(a: i32, b: i32) -> i32
  if a > b then: a - b else: b - a

pub fn main() -> i32
  distance(8, 50)
```

Use `-o` (or `--opt`) for a release build. For example, `voyd -o --run example.voyd` runs the optimized program. The SDK accepts `optimize: true` for the same pipeline.

Run the [small HTTP server](examples/number-server.voyd) with `voyd serve examples/number-server.voyd -o`. In another terminal, `curl http://127.0.0.1:3000/numbers/42` returns `{"value":42,"even":true}`. The [web guide](docs/rewrite/web.md) covers typed request fields, grants and error handling.

With Cargo and Rust 1.97 or newer, run the same server with `voyd serve examples/number-server.voyd -o --runtime native` or build an executable for this machine.

```sh
voyd build examples/number-server.voyd -o --target native --aot --out build/numbers
./build/numbers --port 8000
```

See [native execution and packaging](docs/rewrite/native.md) for grants, precompiled modules and Rust embedding.

[Package adapters](docs/architecture/external-package-adapters.md) let one Voyd API call a shared WebAssembly component, a native Rust crate or a JavaScript provider. Try [Markdown](packages/markdown) on Node or native with the same source and interface grant.

Start [Reading Room](docs/rewrite/application.md) with `npm run example`. Open [localhost](http://127.0.0.1:3000/) and switch libraries. [The application](examples/reading-room/src/main.voyd) has typed GET and POST routes, checked input, recoverable errors, server rendering and a hydrated view. [Its library module](examples/reading-room/src/library.voyd) substitutes two implementations of a trait and keeps a dictionary snapshot.

```sh
node apps/cli/bin/vt.js test examples/reading-room --exact "previewing the last copy keeps the original shelf"
node apps/cli/bin/vt.js test voyd-rewrite/language.voyd --opt
node apps/cli/bin/vt.js --run --debug example.voyd
node apps/cli/bin/vt.js --emit-ir-ast example.voyd
node apps/cli/bin/vt.js --emit-wasm-text --opt example.voyd
```

## Build something

Run `node apps/cli/bin/vt.js bootstrap my-project --template console` to create a starter in a new directory. The other templates are `web-ssr` and `vx-spa`. From the starter directory run `npm install`, then `npm test`. Use `--help` for the command's options. The [SDK](packages/sdk/README.md) also accepts in-memory source, exposes typed calls and reports diagnostics at the original source spans.

- [Language overview](voyd-rewrite/voyd-language-overview.md) and [quick reference](docs/agent-voyd-quick-reference.md)
- [Install the VS Code extension or start the language server](docs/rewrite/editor.md)
- [Run the interactive playground](apps/site/README.md)
- [Standard library](docs/rewrite/stdlib.md), [web](docs/rewrite/web.md), [VX](docs/rewrite/vx.md) and [data formats](docs/rewrite/data.md)
- [Compiler boundary](docs/architecture/codegen-semantics-boundary.md), [runtime ABI](docs/rewrite/abi.md) and [design decisions](docs/rewrite/decisions.md)
- [Rewrite verification, results and commands for a fresh clone](docs/rewrite/verification.md)
- [HTTP server and raytracing benchmarks against JavaScript, Rust, Swift, Java and Go](apps/benchmarks/README.md)
- [Release optimization, measurements and compatibility checks](docs/rewrite/release-performance.md)
- [Mixed HTTP performance with effects, async I/O and JSON](docs/rewrite/mixed-performance.md)
- [Native server measurements on Bunny](docs/rewrite/native-performance.md)
- [Go and Voyd on the mixed server workload](docs/rewrite/go-performance.md)

## Check the checkout

```sh
npm run check
npm run build
npm test
npm run test:rewrite:measure
npm run test:perf
npm run test:distributions
npm run test:browser
```

The default suite includes the frozen acceptance harness, native tests, compiler, SDK, command-line and editor contracts. The last command needs Chrome. Set `VOYD_BROWSER` to an alternate executable if necessary. [Testing](docs/testing/README.md) describes isolated lanes and reproducibility.

Host operations need explicit grants. The bundled JavaScript host treats adapters as trusted code. The runtime supports cooperative cancellation. Use a separate worker or process for hard time and memory limits. See the [host guide](packages/js-host/README.md).
