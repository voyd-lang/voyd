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
test "successor"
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
result exposes the Wasm bytes, the reusable compiled `module`, ABI metadata in
`artifact`, discovered `tests`, public `capabilities` and `external.declarations`.
Use `inspect()` for
possible runtime requests, including private dependencies. Each invocation gets a
fresh instance. Use `optimize: true` for release builds, `emitWasmText: true`
to inspect `wasmText` and `instrument: true` to enable `measure`.

With `includeTests: true`, discovery defaults to the entry module. Set
`testScope: "all"` to include reachable modules. Compile independent test
files as separate entries. Use `runTests({ filter: t => t.title === "successor" })`
to select by title. A failed assertion appears in `summary.results` with the
original error, including its source span. A reporter's `onEvent` can observe
discovery, individual starts and results, and the final summary.

## Self-hosted compiler

Node, the browser SDK, the CLI and the playground use the compiler written in Voyd. The SDK ships that compiler and two matching Wasm runtime objects. `createSdk()` returns synchronously. Its first compiler request loads the guest, and concurrent requests share that initialization. Running an existing Wasm program requires no compiler load. The browser bundle keeps the compiler bytes in a lazy chunk.

To await compiler availability before your first request, use the explicit loader.

```js
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

const sdk = await loadSelfHostedCompiler();
const program = await sdk.compile({
  source: "pub fn main() -> i32 = 6 * 7",
  optimize: true,
});
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
console.log(await program.run({ entryName: "main" })); // 42
```

Both loaders accept builds with `optimizationLevel`. An explicit level takes precedence over the legacy `optimize` flag.

| Level | CLI equivalent | Result |
| --- | --- | --- |
| `"none"` (default) | `--opt-level none` | Ordinary compilation, reachability and linking |
| `"voyd"` | `--opt-level voyd` | Language-specific optimizations and linking |
| `"release"` or `optimize: true` | `--opt` or `--opt-level release` | The same optimized program followed by Binaryen |

In the self-hosted SDK, Node and browser builds load [Binaryen on demand](src/selfhost/post-link.ts) for release builds or Wasm text inspection. The optimizer works on the fully linked module. It preserves the public ABI and rebuilds source locations for the final instruction offsets. `wasm`, `wasmText`, `module`, `run` and `measure` all refer to that final build.

The [checkout bootstrap](../compiler/seed/README.md) uses a versioned Voyd seed. Packaged builds include a `build.json` manifest. Node verifies the compiler and runtime hashes before loading those files. When selecting an explicit standalone compiler path, an adjacent manifest is binding. If there is no manifest, supply trusted matching assets. A seed used to bootstrap a checkout always requires its complete manifest and both runtime objects.

To reproduce the installed compiler in Node, import the exact virtual source tree as SDK compile options. This input selects `"voyd"` so the rebuild uses only the compiler and its matching runtime. It is separate from the Wasm assets and loads only when requested.

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import sources from "@voyd-lang/sdk/selfhost/sources.json" with { type: "json" };

const sdk = await loadSelfHostedCompiler();
const result = await sdk.compile(sources);
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const url = new URL(import.meta.resolve("@voyd-lang/sdk/selfhost/compiler.wasm"));
assert(readFileSync(url).equals(result.wasm));
```

For a trusted local stage, pass its Wasm path to `loadSelfHostedCompiler(path)`. The loader reads the runtime files beside it. The SDK can send a small, closed virtual file tree in one batch. Builds that need source lookups get a fresh read-only grant for the current project. The compiler cannot run the project's package adapters.

Use `await sdk.check(options)` to get the declaration index, sources and diagnostics without generating Wasm or transferring the recursive program view. Use `await sdk.analyze(options)` when you need the checked instructions and public host contracts. On older compilers the SDK uses the inspection entry for checks.

Keep one SDK instance to reuse the decoded runtime, parsed declarations, resolved signatures and independent checked bodies. Each call uses the current sources and probes disk-backed candidates again. The [compiler session](../compiler/IMPLEMENTATION.md#incremental-projects) can also reuse a closed workspace's bindings and relink an isolated edit. A failed check evicts its semantic state. A syntax error leaves the previous valid parse available for repair. Consecutive successful builds can share frozen declaration indexes for unchanged files and frozen declaration entries outside the edited region.

In release mode the SDK keeps one previous Binaryen input and output. A byte-for-byte match lets it return a fresh copy of the optimized bytes. When instructions and names are identical, the SDK can also [update the metadata and source map](src/selfhost/relocate-release.ts). It can replace literal data if the linker produced the same number of nonempty passive segments and the optimizer copied the previous data section verbatim. The mapped instructions must still correspond one to one, with the same file, order and grouping of source positions. The SDK compiles a new module so its custom sections describe the new sources. A request for Wasm text always runs Binaryen.

Concurrent calls use separate instances. The session keeps at most one idle compiler. Discard the SDK between unrelated trust domains or pass `{ compilerCache: "none" }` as the second argument to `loadSelfHostedCompiler(path, options)` to disable all reuse. The browser loader and `createSelfHostedCompiler` accept `compilerCache` in their options object.

After a project call, `await sdk.parseCacheStats()` reports `parsed` and `reused` module counts including bundled libraries. `reusedDeclarations` counts declarations reused inside changed modules. It returns `undefined` when the cache is disabled, no compiler is idle or the selected stage predates these counters. Standalone `parse` calls have a separate one-file cache.

`await sdk.semanticCacheStats()` reports the latest session's `signatures`, `reusedSignatures`, `checkedBodies`, `reusedBodies`, `invalidatedBodies`, `emitted` and `reusedEmission`. A body outside the invalidated group can still require checking if it allocates specializations or contributes other state. Emission counts refer to reachable program functions before Binaryen. Check-only calls report zero for both emission counts. Availability follows the same rules as parse statistics.

A build returns a declaration index, sources and diagnostics. Use `await sdk.parse({ file, source })` for syntax, including diagnostics for a partial file, and `await sdk.document(options)` for public declarations and comments. [Editor queries](#editor-analysis) have their own synchronous API.

To manage compiler asset URLs yourself in a browser or worker, use the explicit browser loader. With Vite, import the published Wasm assets as URLs.

```js
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost/browser";
import compilerUrl from "@voyd-lang/sdk/selfhost/compiler.wasm?url";
import runtimeUrl from "@voyd-lang/sdk/selfhost/runtime.wasm?url";

const sdk = await loadSelfHostedCompiler({ compilerUrl, runtimeUrl });
const program = await sdk.compile({ source: "pub fn main() -> i32 = 42" });
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
console.log(await program.run({ entryName: "main" })); // 42
```

For measured builds, also supply `instrumentedRuntimeUrl` for `@voyd-lang/sdk/selfhost/runtime-instrumented.wasm`. When the bytes are already loaded, both SDK entries accept `createSelfHostedCompiler({ compiler, runtime, instrumentedRuntime })`. The browser uses only the supplied sources and omits the Node HTTP listener. Requesting `emitWasmText` loads Binaryen to disassemble the output.

If another worker or a build step already compiled your Voyd program, import `programFromModule` from `@voyd-lang/sdk/selfhost/browser` and pass the `WebAssembly.Module`. This binds the SDK execution methods, including `runManaged` with worker isolation, without loading compiler assets. The [VX playground](../../apps/site/app/playground/preview.ts) uses this path to run the application separately from its compiler.

### Explain compiler costs

Pass `explainCosts: true` to the self-hosted compiler to include source-level decisions in a successful build. The default result omits `costs`. Ordinary diagnostics and Wasm output are unchanged.

```js
const result = await sdk.compile({
  source: "pub fn main() -> i32 = [1, 2, 3].len()",
  optimizationLevel: "voyd",
  explainCosts: true,
});
if (result.success) {
  for (const { kind, certainty, span, reason, related } of result.costs)
    console.log(kind, certainty, span, reason, related);
}
```

A [report](../../apps/benchmarks/results/costs/README.md) describes decisions after Voyd lowering, before optional Wasm post-link. `emitted` means the operation is present if execution reaches that point. `possible` indicates a conditional cost, and `avoided` records a saving. For a possible copy, `span` identifies the snapshot and `related` identifies a later mutation. For a closure or a direct resumable call, related spans point to captures or the callee. Offsets are UTF-16 in `result.analysis.sources`. Use `instrument: true` with `measure` separately for runtime counts.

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

Use `vt run --debug path/to/main.voyd` or `vt test --debug path/to/src`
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
rejects `roots.std` overrides. The compiler reuses results only after validating
current inputs and dependencies. Use `createSdk({ compilerCache: "none" })`
to disable reuse between requests.

### Restrict project sources

Pass a synchronous `sourcePolicy` to a project operation such as `compile` or
`check`. Return a diagnostic message to deny a file or `undefined` to allow it.

```ts
const result = await sdk.compile({
  entryPath: "src/main.voyd",
  sourcePolicy: ({ file, packageName }) => {
    if (file.includes("/archive/")) return "Archive reads disabled";
    if (packageName === "legacy") return "Use the current catalog";
  },
});
```

The SDK checks the entry and every existing candidate the compiler probes,
including dependencies of packages. `file` is normalized with forward slashes.
For dependencies, `module` is the requested module and `packageName` identifies
an external package. Node checks disk aliases under both their logical and
real paths. Denial stops resolution even for an alternate candidate or a
facade. Policy builds skip bulk virtual source transfer. Unprobed files and
the bundled standard library stay outside the policy.

This controls what enters the compiler. The SDK can read a file to establish
that it exists. Use filesystem permissions to restrict the SDK itself. On
denial, async project operations look for a chain of parsed `use` declarations
in allowed sources. For other references and synchronous editor queries the
diagnostic can point directly to the denied file.

## Serve VX pages with Vite

The [SSR starter](../../apps/cli/templates/vx-ssr/vite.config.js) registers `vxSsr(options)` from `@voyd-lang/sdk/vx-ssr`. Its optional `root` defaults to the working directory. The plugin compiles two programs and serves the browser assets from `client/`.

| Request | Entry in `src/server.voyd` | Additional grants |
| --- | --- | --- |
| Page GET | `request(location)` returns an optional public page document. `page(doc)` renders its tree. | `loaders` for `request`, none for `page` |
| `GET /__vx/seed?path=…` | `request(location)` only | `loaders` |
| `/api/*` | `main()` registers routes with the SDK web host | `api` for request handlers |

Both page requests pass `ssr::PageLocation` with a pathname, the search string including `?` when present and ordered, decoded `params`. The shared site matches the pathname and installs `ssr::CurrentLocation` for the loaders and views. The response contains only the public data of the selected branch. See [nested pages](../reference/docs/language.md#compose-the-screen).

Both grant lists default to empty. Supply an array of SDK grants for each boundary, for example `vxSsr({ loaders: [catalogRead], api: [catalogRead, catalogWrite] })`. The browser services `api.read` and `api.write` are independent of both lists. Any client can call a page or API URL directly. Enforce authorization and CSRF protection in server code.

Pass `web` to set the API's [HTTP permissions](../web/README.md#credential-permissions), for example `vxSsr({ web: { origin: "http://localhost:5173", credentialCookies: ["__Host-session"] } })`. The plugin forwards this policy to `serveWebModule` in development, after each rebuild and in preview. It grants no HTTP permissions by default. Use the exact origin visible to the browser.

`compileVxSite({ root, optimize })` applies the exported `publicVxSources` policy to `src/browser.voyd`. It rejects transitive imports through a `server/` directory or `server.voyd`. It writes `client/generated/app.wasm` and `pages.ts`, returns the compiled server module and, when optimized, writes `dist/server.wasm`. The browser transport uses a generated `Pages` binding with the same seed shape as the server. Keep the exact `<div id="app"></div>` mount in the HTML shell.

Use the same pathname for a direct visit and a page request. Literal segments can include dots and leading underscores. The plugin redirects `/index.html` to `/` with its query intact. Keep `/api/`, `/__vx/`, `/assets/`, `/generated/`, `/node_modules/` and Vite's `/@` and `/__vite` prefixes free for the host.

Development recompiles on Voyd edits. The plugin publishes browser files and reloads the page only after the matching API starts. A failed compile or startup leaves the previous build running. Preview uses the built files. Both modes start a private loopback HTTP listener for API traffic. Use these servers locally. A deployment needs an SSR host, the private server module and the matching public assets.

## Inspect generated implementations

The self-hosted compiler's `analyze({ entryPath })` result exposes `expansions`, the same readable [implementation templates](../reference/docs/language.md#declarative-derivations) shown by `voyd expand`. The current compiler returns an empty string when there are none. Older stages may omit the field. Use the editor analysis API for source locations, generated definitions and references.

## Editor analysis

Use `@voyd-lang/sdk/analysis` for navigation and diagnostics in Node.
Importing it synchronously reads and verifies the dedicated analyzer. The
analyzer includes the standard library and has no Wasm backend. It does
not execute the project. Each call returns an immutable snapshot with
half-open UTF-16 ranges, including in CRLF and non-ASCII text.

```js
import { createAnalysisSession } from "@voyd-lang/sdk/analysis";

const session = createAnalysisSession();
const entryPath = "/src/main.voyd";
const source = "obj Box { value: i32 }\nfn read(b: Box) -> i32 = b.value";
const snapshot = session.analyze({
  entryPath,
  source,
  memberAt: { file: entryPath, start: source.lastIndexOf("value") },
});
console.log(snapshot.members?.map(item => item.name)); // ["value"]
console.log(snapshot.references.at(-1)?.definition); // declaration token
session.clear();
```

The [source model](src/analysis/model.ts) exposes modules, declaration outlines,
definitions, inferred signatures, scope ranges, resolved references, imports,
exports and diagnostics. For functions without an annotation, `inferredEffects`
lists the declaration span, UTF-16 insertion offset and effect names in source
syntax. An empty list of effects means the inferred row is `()`.
For an incomplete annotation, `effectAdditions` lists only the missing
effects. Its `written` range identifies the bare type, the final list entry
(including `open`) or the insertion point in an empty row.
A file module uses an empty range at offset zero.
Pass the start of a member token to inspect its receiver. An unresolved call
can contribute candidates. Inspect diagnostics before applying an edit.

Use `analyze(options)` for a fresh check or keep one session per workspace.
`session.analyze(options)` returns diagnostics and available navigation facts
for the supplied text, including incomplete edits. After a failed check, the
next query compares its inputs with the last successful check. Moving
`memberAt` refreshes receiver choices even if the source stayed the same.
`session.stats()` reports module and body reuse when a cached guest is idle.
`clear()` releases the previous project. Supply `files` for an in-memory tree,
or `entryPath`, `sourceRoot` and a synchronous `readFile(path)` for an overlay.
An absent path returns `undefined`. A synchronous `resolvePackage(name)` can
supply package roots. The next request probes the new reader again.

Browser tools can await a trusted analyzer URL once, then query synchronously.
With a precompiled `WebAssembly.Module`, call `createAnalysis(module)` on the
same entry point. Put large checks in a worker.

```js
import { loadAnalysis } from "@voyd-lang/sdk/analysis/browser";
import url from "@voyd-lang/sdk/selfhost/analysis.wasm?url";

const editor = await loadAnalysis(url);
const session = editor.createAnalysisSession();
console.log(session.analyze({ source: "fn answer() = 42" }).diagnostics); // []
```

### Migrating tools

The standalone `@voyd-lang/compiler` package and its deep imports have been retired. See the [compiler migration guide](../compiler/README.md#migrating-compiler-clients) for source options, return types and an example.

| Earlier use | Current API |
| --- | --- |
| `@voyd-lang/compiler/analysis.js` or `result.analysis.definitions` | Import `analyze`, `createAnalysisSession`, `bundledSources` and editor types from `@voyd-lang/sdk/analysis`. Build summaries use a smaller model. |
| TypeScript parser nodes | Use the [Voyd syntax result](src/selfhost/types.ts). The Node analysis entry and `@voyd-lang/sdk/compiler` expose synchronous `parse`, which throws `ParseError` with a `diagnostic` on failure. `sdk.parse` and the browser `parse` helper return promises with syntax and diagnostics. |
| Direct compiler exports | `@voyd-lang/sdk/compiler` offers async `compile` and synchronous editor helpers. Use `await sdk.analyze(options)` for the checked program view or `await sdk.check(options)` for a build summary. |
| `capabilityDeclarations` and `publicExternals` from `sdk/bindings` | Read `result.capabilities` and `result.external.declarations` on a successful compilation. |
| `createDocumentationModel({ analysis, ... })` | Use `(await sdk.document(options)).model` or `(await generateDocumentation(options)).model`. The HTML and JSON renderers accept that model. |
| `compiler: "bootstrap"` or `--compiler bootstrap` | Omit the selector for the packaged compiler. Use a trusted stage path to select a specific build. |

## Browser and Deno

Use the browser entry with an ESM bundler and supply all sources in memory.
The browser bundle leaves Binaryen and the package adapter runtime to the consumer's bundler.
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

Node and browser runs start with **no external access**. A program can compute,
handle operations locally and schedule its own tasks. Reading time, writing
output, calling a package adapter and starting an HTTP listener each require
an explicit host decision. Compiling a program or inspecting its requirements
never loads an adapter.

```ts
import { createSdk, grant } from "@voyd-lang/sdk/browser";

const sdk = createSdk();
const program = await sdk.compile({
  source: `pub fn main(): output::Output -> void
  print("hello")`,
});
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));

const call = { entryName: "main" };
const lines: string[] = [];
const grants = [grant.output(text => lines.push(text))];

await program.run({ ...call, grants });          // one call
await sdk.run({ ...call, wasm: program.wasm, grants });

const sandbox = sdk.sandbox({ grants, limits: { maxOutputBytes: 4096 } });
console.log((await sandbox.inspect(program, call)).missing); // []
await sandbox.run(program, call);
await sandbox.run(program.wasm, call);
```

A sandbox captures a fixed set of grants and limits. It accepts a successful
compile result, Wasm bytes or a `WebAssembly.Module`. Each run gets a fresh
instance, task group and budget. Only the host functions and any state they
close over are shared. A call cannot add grants to the sandbox. `runManaged`,
`measure` and `runTests` use the same policy. Test budgets apply per case.

Use `program.inspect({ entryName })` or `await sdk.inspect(wasm, { entryName })`
to read requirements without instantiating the module. The report includes
capability IDs, operations, external functions and platform services. The
optional `request` section lists HTTP callbacks separately. Startup grants
never satisfy callback requests.
`sandbox.inspect` compares requests to its grants. The `missing` list reports
missing and incompatible bindings and names the external function for
delegated operations. Omit the entry to inspect the module. Older artifacts
report `scope: "module"` even when an entry is supplied. Inspection includes
conditional paths. A run checks each actual call and can succeed without
grants for unused branches. Treat module metadata as informational.

### Choose a grant

| Constructor | Authority given to Voyd |
| --- | --- |
| `grant.operation(Database.lookupByKey, read)` or `Database.lookupByKey(read)` | One operation and overload with a checked data contract |
| `grant.capability(Database, handlers)` | Every operation listed in this version of the descriptor |
| `grant.external(externals.find, pg, { capabilities: [DbRead] })` | One adapter method with an explicit capability approval |
| `grant.adapter(pg, { functions: [externals.find], capabilities: [DbRead] })` | A selection of methods from one provider |

Use `grant.handler(binding, (control, ...args) => control.resume(value))`
for direct access to the continuation, source span and cancellation signal.
`grant.handler("demo.database.by_key", handler)` uses an exact ID without a
generated schema. Use typed bindings for reusable policies. A suffix or a
display label never dispatches a request. Duplicate grants fail at setup.

The SDK exports `Input`, `Output`, `Stderr`, `Exit`, `Env`, `Read`, `Write`, `Log`, `Clock` and `Sleep` descriptors.
Use `Read.readDir(handler)`, `Read.read(handler)`, `Write.createDir(handler)` or `Write.write(handler)` independently.
Bind `Write.removeFile(path => …)`, `Write.removeDir(path => …)`
and `Write.rename((path, to) => …)` separately. These operations return
`Ok` with the unit value `{}` or `Err` with an `IoError` containing `code`
and `message`. An SDK handler defines its own path policy. Authorize both
names before renaming, including when replacing an existing file. See
[CLI grants](../../apps/cli/README.md#scoped-file-access) for the standard policy.

Descriptors have no access to the host until bound. `grant.input(readLine)` treats
`null` or `undefined` as end of input. Use `grants: [grant.sleep(systemClock)]` for delays or `grants: [grant.clock(systemClock)]` for readings.
`grants: grant.time(systemClock)` supplies
real time. Spread `...grant.time(systemClock)` inside a longer grant list. Use `grant.time(createDeterministicRuntime())` for a host-driven
clock. To supply only the wall clock, use `Clock.systemNow(() => 123n)`.

### Streaming bytes

The [binary I/O API](../std/README.md#streaming-bytes) is unstable.
`grant.inputBytes((max, signal) => ...)` accepts a synchronous or async
reader. Return a nonempty `Uint8Array` up to the requested size, or
`null` or `undefined` at EOF. `grant.outputBytes((bytes, signal) => ...)`
waits for the whole chunk to be accepted. Both callbacks receive an
`AbortSignal`. A rejected operation becomes an `IoError` in Voyd.
Cancellation ends the run.

Use `ReadStdin.readBytes` and `WriteStdout.writeBytes` for direct control
over the typed results, including custom I/O errors and short writes.
Output limits count the bytes offered on each call before dispatch.

For files, grant `ReadAt.readAt` and `Append.append` independently. A
handler for `ReadAt.readAt` receives a path, a `bigint` byte offset and a
positive `number` bound. Return an `Ok` with `Some` bytes or `None` for EOF,
or an `Err` with an `IoError`. An `Append.append` handler takes the path and
a `Uint8Array`. Check the path for each operation before accessing it.
See [streaming files](../std/README.md#streaming-files).

### Handling diagnostics and exit

Each stream takes its own callback. Use the typed `Log.write` binding to
filter, format and route structured records yourself. For a compiled copy
of the [diagnostics example](../../examples/diagnostics.voyd), this host
collects direct diagnostics and errors in memory.

```ts
import { grant, Log, VoydExit } from "@voyd-lang/sdk";

const diagnostics: string[] = [];
try {
  await program.run({
    entryName: "invalid",
    grants: [
      grant.stderr(text => diagnostics.push(text)),
      Log.write(({ level, message }) => {
        if (level.$variant === "Error") diagnostics.push(message);
      }),
      grant.exit(),
    ],
  });
} catch (error) {
  if (!(error instanceof VoydExit)) throw error;
  console.log(error.code); // 2
}
```

`grant.exit()` rejects the run with `VoydExit` after cooperative cleanup,
including in an isolated worker. The signed i32 code is independent of the
entry's result type. The SDK never exits the embedding process. For a custom
policy, return `control.exit(code)` from `grant.handler(Exit.exit, ...)`,
or use `control.end(value)` to supply an ordinary entry result. The operation
uses a resumable void wire signature. Resuming it violates the contract and
the Voyd `exit` wrapper panics.

### Generate bindings from a Voyd contract

Write the contract in a Voyd source file. A public trait can declare a
capability without an adapter, a call site or a program entry point.

```voyd
@capability(id: "demo.database")
pub trait Database
  @operation(id: ".by_key")
  fn lookup(self, key: String) -> String
  @operation(id: ".by_id")
  fn lookup(self, id: i64) -> String
```

Run `voyd generate bindings ./src --out generated/grants.ts`, or call
`generateBindings(program)` to get the TypeScript source. Pass `--check`
to verify existing files. `voyd generate adapter ./src` also writes
`grants.ts` alongside the provider bindings. Keep the implementation in a
separate file. Regenerate when the Voyd declarations change.

```ts
import { grant } from "@voyd-lang/sdk/grants";
import { Database, type DatabaseHandlers } from "./generated/grants.js";

const handlers: DatabaseHandlers = {
  lookupByKey: key => key.toUpperCase(),
  lookupById: async id => String(id),
};
const one = Database.lookupByKey(handlers.lookupByKey);
const both = grant.capability(Database, handlers);
```

A unique method such as `read` gets the ID `demo.database.read`. A leading
dot on an explicit operation ID appends it to the capability ID. An absolute
ID remains unchanged. Pin overload IDs before publishing. Otherwise overloads
use signature-derived IDs. Keep existing IDs during source renames.
`@effect` remains accepted with its original ID rules. The generator supports
concrete, immutable methods with data-only parameters and results. Generic,
mutable and unsupported data shapes produce a generation error.

### Adapter scope

`grant.adapter(provider)` selects only methods with empty capability rows.
With `capabilities` it also selects methods whose full row is approved. Use
`functions` or `grant.external` to pin a smaller surface. A provider name
such as Postgres confers no filesystem, network or database access on the
program. Declare reads and writes separately and restrict the database client
itself to the intended resources. Host JavaScript runs with the host's own
privileges. Load only trusted providers.

A portable component can request only operations declared by the selected
function and supplied in its nested `grants`. Those handlers belong to that
function. Top-level grants and sibling functions are independent.

```ts
const delayed = grant.external(externals.delayed, provider, {
  grants: [Sleep.sleep(async milliseconds => advance(milliseconds))],
});
```

Node's `loadVoydPackageAdapters({ interfaceIds, startDir, wasm })` imports
approved providers and restricts them to interfaces used by the module.
A browser registry provides the same adapter objects. Select the functions
explicitly when constructing grants. See the
[adapter guide](https://github.com/voyd-lang/voyd/blob/main/docs/architecture/external-package-adapters.md)
for package layout, platform implementations and component bindings.

### Cancellation and limits

- `runManaged` returns an `outcome` promise, `cancel(reason)`, `stats()`
  and detached failures. Local cancellation is cooperative.
- `limits.maxTasks` counts child and detached task creations across the run.
  `limits.maxOutputBytes` counts binary output plus UTF-8 bytes in stdout, stderr and log messages before filtering. The
  write that would exceed the limit never reaches the handler.
- `limits.timeoutMs` starts a fresh worker and sets a wall-clock deadline
  including startup. `isolation: "worker"` opts into a worker without a
  deadline. Cancellation and deadlines can interrupt synchronous Wasm loops.
  Limit breaches reject with `ExecutionLimitError`.
- Worker arguments and results must be structured-cloneable. Browser policy
  must allow blob workers. Synchronous adapter imports additionally require
  shared memory, normally a cross-origin isolated page. Unsupported worker
  execution fails closed. The HTTP listener runs in-process and rejects
  worker settings and deadlines.
- Host callbacks and providers execute in the owner's realm. They must honor
  cancellation and enforce their own resource limits. A worker does not bound
  total memory or isolate compilation. Control compiler inputs and run trusted
  Voyd artifacts. Use process limits where you need a memory ceiling.

### CLI correspondence

The [CLI](https://github.com/voyd-lang/voyd/blob/main/apps/cli/README.md) uses the same grants and limits. `voyd run app.wasm --grant output` installs a standard output grant. `voyd inspect app.wasm --entry main --json` reports possible requests without running the application. An HTTP entry can have a separate `request` report for its route handlers. Pass startup and request grants separately when serving.

## Storage and authentication

Use the [storage API](../std/README.md#typed-storage) from Voyd. Select providers and permissions in the host. The SDK exports `memoryStorage`, `indexedDbStorage`, `webPersistentStorage` and `webTemporaryStorage` from the browser and Node entry points. Select localStorage with `webPersistentStorage({ namespace }).grants({ persistent: "readwrite" })` and sessionStorage with `webTemporaryStorage({ namespace }).grants({ temporary: "readwrite" })`. Both still support destructuring the original pair of grants. The browser services require the corresponding platform API.

```ts
import { indexedDbStorage } from "@voyd-lang/sdk/browser"

const db = indexedDbStorage({ namespace: "social", collections: ["drafts"] })
const grants = db.grants({ persistent: "read", temporary: "readwrite", collections: "readwrite" })
```

Pass `grants` to a run or managed VX mount. Unselected lifetimes get no access. Each accepts `read`, `write` or `readwrite`. Collection reads include both ordinary and versioned pages. Individual handlers (`db.read`, `db.versions`, `db.write`) and key grants (`db.persistent`, `db.temporary`) remain available. Close the provider when the last client finishes. For server persistence, use [LMDB](../storage-lmdb/README.md) with a dedicated application directory.

`storageRegistry()` creates an empty host-owned registry. Register a factory with `registry.register("test", memoryStorage)` and call `await registry.open({ provider: "test", namespace: "app", collections: ["drafts"] })`. For custom backends use `defineStorageProvider` from `@voyd-lang/sdk/storage` with two key stores, `get`, `scanVersioned`, `commit` and `close`. A legacy key-grant tuple must contain exactly the read and write capabilities for its declared lifetime, in that order, with their complete operation sets. The factory must enforce the supplied namespace and collection allowlist. Use `collectionNames`, `validateCollection`, `prepareScan`, `validateChanges` and `applyChange` to share the same validation, cursor encoding and revision semantics. Scan values and revisions must come from one database snapshot. Check every revision against the original transaction snapshot and then apply writes in order, rolling back the entire batch on failure. See the [provider registration guide](../../apps/cli/README.md#storage-providers).

The web server accepts startup grants in `run`, shared request grants in `request` and a synchronous `requestGrants(info)` callback for grants specific to one request. The callback receives the method, encoded path, matched route, path parameters and cancellation signal. Duplicating a shared operation is an error. Use `web` for [cookie, credential and response permissions](../web/README.md#credential-permissions).

```ts
import { createSdk } from "@voyd-lang/sdk"
import { openLmdbCollections } from "@voyd-lang/storage-lmdb"

export async function serve() {
  const db = await openLmdbCollections({
    path: "./data/node-app",
    collections: ["profiles", "handles", "posts"],
  })
  try {
    const server = await createSdk().serveWebApp({
      entryPath: "src/main.voyd",
      web: { origin: "https://app.example", credentialCookies: ["__Host-app"] },
      request: { grants: db.grants({ collections: "readwrite" }) },
    })
    if (!server.success) throw new Error("Could not compile the server")
    await server.closed
  } finally {
    await db.close()
  }
}
```

The SDK rejects client-only operations in request grants, including delegated grants. Applications compose [authentication primitives](../auth/README.md) in Voyd. There is no shared client session on a web server.

The Node entry point `@voyd-lang/sdk/auth` exports `passwordGrant()`, `tokenGrants()`, `codeGrant(key)`, `totpGrant(key)` and `passkeyGrant(relyingParties)`. Add selected grants to `request.grants`. Spread the array returned by `tokenGrants()`. Pass `oidcGrants(key, providers)` as `requestGrants` so that each callback uses its own request binding. The browser-only `browserAuthenticator()` grant is available from `@voyd-lang/sdk/auth/browser`. The [auth guide](../auth/API.md) lists platform requirements and transport permissions.

## Other entry points

- Node's `sdk.serveWebApp({ entryPath, port: 0 })` starts a loopback listener
  on an available port. A successful result exposes `url`, `routes`,
  `openapi`, the compiled `result` and an async `close()`. Supply startup
  grants under `run` and per-request grants separately under `request`.
  The HTTP document at `/openapi.json` requires `exposeOpenApi: true`.
- `import { serveWebModule } from "@voyd-lang/sdk/web"` loads only the Node
  serving path. Pass `{ wasm, port: 0, run, request }` to serve a precompiled
  artifact with the same grants and lifecycle. The return value is a
  `WebServer` without compilation results. The same function is available
  as `sdk.serveWebModule`.
- `@voyd-lang/sdk/doc-generation` exports `generateDocumentation`. Pass
  `{ entryPath, format: "html" }` or `{ entryPath, format: "json" }` and
  inspect `diagnostics` before publishing `content`. A directory entry
  selects `pkg.voyd` or `main.voyd` in that directory or its `src` child.
  HTML is self-contained by default. Pass `htmlFileName: "index.html"` to
  split it by module. Write `content` to that file and each `[name, html]`
  in the returned `pages` map to a sibling file. Use a fresh directory
  when publishing to avoid retaining pages for removed modules.
  A member's optional `references` list identifies UTF-16 ranges in its
  published signature. Each range has an inclusive `start` and exclusive
  `end`. A `target` names a reachable public path. Ranges without a target
  represent type parameters. Older compiler stages may omit references.
  Set `compiler` to a trusted Wasm stage path to override the packaged compiler.
- `@voyd-lang/sdk/compiler` offers the [direct helpers](#migrating-tools).
  `@voyd-lang/sdk/js-host` exposes the Wasm host, clock implementations and
  package adapter constructors.

## Verify a checkout

After `npm ci`, run `npm run test:distributions` at the repository root to
build and install the Voyd tarballs in a temporary project. The check uses
the installed CLI, language server, Markdown provider, SDK entry points, TypeScript declarations
and Vite development and production builds. Run
`VOYD_BROWSER_TEST=1 npm run test:distributions` to execute the production
bundle in a fresh Chrome profile as well. Set `VOYD_BROWSER` to the path of a
Chromium executable if the default Chrome installation is unavailable.
