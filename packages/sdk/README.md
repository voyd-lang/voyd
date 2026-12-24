# Voyd SDK

The SDK compiles Voyd source to WebAssembly and runs public entry points with
explicit host grants. Use ESM and an engine with WebAssembly GC and tail calls.
An asynchronous host operation returns a request from Wasm. The SDK resolves
it through a grant and resumes the same instance. These examples use Node 26.

## Compile, run and test

```js
import { createSdk } from "@voyd-lang/sdk";

const sdk = createSdk();
const source = `pub fn next(n: i32) -> i32 = n + 1
test "successor":
  assert(next(41) == 42)`;

const result = await sdk.compile({ source, includeTests: true, instrument: true });
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));

const call = { entryName: "next", args: [41] };
console.log(await result.run(call));                    // 42
console.log(await sdk.run({ wasm: result.wasm, ...call })); // 42
console.log((await result.runTests()).passed);          // 1
console.log((await result.measure(call)).peakLiveFrames); // 1
```

Compilation failures return `success: false` with diagnostics and analysis.
Spans carry the source file and half-open UTF-16 offsets. A successful
result exposes the Wasm bytes, the ABI metadata in `artifact`, discovered
`tests`, `effects.table.ops` and `external.functions`. Each invocation gets a
fresh instance. Use `optimize: true` for release builds, `emitWasmText: true`
to inspect `wasmText` and `instrument: true` to enable `measure`.

With `includeTests: true`, discovery defaults to the entry module. Set
`testScope: "all"` to include reachable modules. Compile independent test
files as separate entries. Use `runTests({ filter: t => t.title === "successor" })`
to select by title. A failed assertion appears in `summary.results` with the
original error, including its source span. A reporter's `onEvent` can observe
discovery, individual starts and results, and the final summary.

## Debug a run

The Node entry exports `formatVoydStack`. Pass the bytes or compiled module
used for that run. The helper maps V8 Wasm frames to Voyd call sites without
reading source files or changing the original error.

```js
import { formatVoydStack } from "@voyd-lang/sdk";

try {
  await result.run({ entryName: "next", args: [2147483647] });
} catch (error) {
  console.error(formatVoydStack(error, result.wasm));
}
```

Use `vt --run --debug path/to/main.voyd` or `vt test --debug path/to/src`
for these locations and the JavaScript stack. The compiler supplies source
maps in both modes. V8 can omit tail calls, inlined calls and frames across
suspension. Frames without a mapping retain their original text. The CLI
never opens files named by a separately supplied Wasm module.

## Sources and packages

Pass `entryPath` to read a Voyd file from disk. The default source root is its
nearest `src` ancestor or the entry's directory. Supply `roots.src` to set it
explicitly. A `pkg::math` import can resolve through
`packages: { math: "../vendor/math/src" }` or `pkgDirs: ["../vendor"]`.
Relative package paths start at the source root. Each package exposes a
`pkg.voyd` entry. Directory discovery checks each named package and its
`@voyd-lang` scoped form, respecting a package's `voyd.source` manifest
entry or looking for `src/pkg.voyd` and `pkg.voyd`. Node also checks ancestor
`package.json` files for `voyd.packageDirectories` and ancestor `node_modules`.

For source strings and file maps, disk lookup is disabled unless the caller
supplies a source root or explicit package paths. A supplied `source` overrides
the entry in `files`. The compiler bundles its trusted standard library and
rejects `roots.std` overrides. By default the SDK caches parsed syntax from
the previous build by path and content. Every compile resolves dependencies,
checks the program and emits fresh code. Use `createSdk({ compilerCache: "none" })`
to disable the parse cache.

## Browser and Deno

Use the browser entry with an ESM bundler and supply all sources in memory.
The browser bundle leaves Binaryen and MessagePack to the consumer's bundler.
For interactive editors, run compilation in a worker.

```js
import { createSdk } from "@voyd-lang/sdk/browser";

const result = await createSdk().compile({
  files: {
    "main.voyd": "use pkg::math::twice\npub fn main() -> i32 = twice(21)",
    "vendor/math/src/pkg.voyd": "pub fn twice(n: i32) -> i32 = n * 2",
  },
  pkgDirs: ["vendor"],
});
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
console.log(await result.run({ entryName: "main" })); // 42
```

Deno's `npm:@voyd-lang/sdk/deno` entry uses Deno's Node compatibility APIs.
Grant filesystem access to the relevant source and package directories for
disk builds. Deno's process permissions apply independently of Voyd grants.

## Host grants and isolation

Ordinary execution grants no ambient I/O. The host chooses which operations
to provide for each run. Prefer stable operation IDs.

```js
import { createSdk } from "@voyd-lang/sdk";

const program = await createSdk().compile({
  source: `pub fn main(): output::Output -> void
  print("hello")`,
});
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
await program.run({
  entryName: "main",
  handlers: {
    "voyd.std.output.write": (control, text) => {
      process.stdout.write(text);
      return control.tail();
    },
  },
});
```

Use `loadVoydPackageAdapters({ interfaceIds, startDir, wasm })` from the Node
entry to import explicitly approved providers, then pass the resulting
`adapters` to `run`. With `wasm`, the loader also filters the grant list to
interfaces used by the module. A Node provider can be a JavaScript module
or an import-free portable Wasm component. Ship the component together with
the prebuilt `.wasm.mjs` generated by `voyd build adapter`. Declare the files in
`voyd.adapter.portable` and `voyd.adapter.bindings` respectively. The SDK checks
the component digest and loads the trusted bindings without running Jco.
Omitting `bindings` requests local generation on Node.
`findVoydBrowserPackageProviders` and
`findVoydNativePackageProviders` resolve provider metadata and paths without
running the provider. `findVoydPackageAdapterSpecifiers` returns JavaScript
module specifiers for browser bundlers. Restrict the imported adapters with
`restrictVoydPackageAdapter`.
Effectful externals additionally require the host to grant their declared
capability IDs through `capabilities`. JavaScript and linked Rust providers
run with the privileges of the host process. See the
[adapter guide](https://github.com/voyd-lang/voyd/blob/main/docs/architecture/external-package-adapters.md)
for package metadata, grants and authoring examples.

Use `runManaged` for an `outcome` promise, `cancel(reason)`, task statistics
and detached failures. Cancellation is cooperative. It cannot interrupt
synchronous CPU loops. Hosts running untrusted programs must enforce time
and memory limits in a separate worker or process, control all compiler
inputs and grants, and execute only trusted Wasm artifacts. A Voyd panic
rejects with `VoydPanic`. Missing capabilities, host exceptions and raw Wasm
traps can also reject a run.

## Other entry points

- Node's `sdk.serveWebApp({ entryPath, port: 0 })` starts a loopback listener
  on an available port. A successful result exposes `url`, `routes`,
  `openapi`, the compiled `result` and an async `close()`. Supply startup
  grants under `run` and per-request grants separately under `request`.
- `import { serveWebModule } from "@voyd-lang/sdk/web"` loads only the Node
  serving path. Pass `{ wasm, port: 0, run, request }` to serve a precompiled
  artifact with the same grants and lifecycle. The return value is a
  `WebServer` without compilation results. The same function is available
  as `sdk.serveWebModule`.
- `@voyd-lang/sdk/doc-generation` exports `generateDocumentation`. Pass
  `{ entryPath, format: "html" }` or `{ entryPath, format: "json" }` and
  inspect `diagnostics` before publishing `content`. A directory entry
  selects `pkg.voyd` or `main.voyd` in that directory or its `src` child.
- `@voyd-lang/sdk/compiler` exposes the compiler's parser, analyzer and emitter.
  `@voyd-lang/sdk/js-host` exposes the Wasm host, clock implementations and
  package adapter constructors.

## Verify a checkout

After `npm ci`, run `npm run test:distributions` at the repository root to
build and install the Voyd tarballs in a temporary project. The check uses
the installed CLI, Markdown provider, SDK entry points, TypeScript declarations
and Vite development and production builds. Run
`VOYD_BROWSER_TEST=1 npm run test:distributions` to execute the production
bundle in a fresh Chrome profile as well. Set `VOYD_BROWSER` to the path of a
Chromium executable if the default Chrome installation is unavailable.
