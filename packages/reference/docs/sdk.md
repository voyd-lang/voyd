# Using the SDK

Use the JavaScript SDK when your application needs to compile Voyd, call a
function or run tests. Your JavaScript program is the **host**. It chooses
which services the Voyd code can use.

## Compile and call a function

These examples use TypeScript, ES modules and Node 26. To use the version
in this checkout, run `npm ci` and `npm run build` at the repository root.
Save the first example there as `double.ts` and run `node double.ts`.
Later examples reuse the imports and `sdk` from this one.

<!-- example: sdk.ts#double -->
```typescript
import { createSdk, grant } from "@voyd-lang/sdk";

const sdk = createSdk();
const program = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (program.success) {
  console.log(await program.run({ entryName: "double", args: [21] }));
} else {
  for (const { message, span } of program.diagnostics) {
    console.error(span.file, span.start, message);
  }
}
```

The result is `42`. `compile` returns diagnostics if the source fails to
compile. On success, `run` calls the `pub` function named by `entryName`.
You can call it again with different `args`. Calls share compiled instructions
and each gets a fresh WebAssembly instance. Use `program.wasm` to save the
bytes or `sdk.run({ wasm, entryName: "double", args: [21] })` to run saved bytes.

Arguments and results are checked against their Voyd types. For instance,
`i32` maps to a JavaScript `number`, `i64` and `u64` use `bigint`, and
`Bytes` uses `Uint8Array`. Use [typed data](language.md#data-and-host-interop)
for records and unions.

## Choosing source files

Use `source` for a single string. In Node, pass `entryPath` alone to read a
file from disk. A directory named `src` enclosing the entry is the default
source root. Without one, the entry's directory is the root. Set `roots.src`
to override it.

Supply `files` for an in-memory project. Paths are relative to the source
root. For example, `src::geometry` resolves to `geometry.voyd` here.

<!-- example: sdk.ts#project -->
```typescript
const project = await sdk.compile({
  entryPath: "main.voyd",
  files: {
    "geometry.voyd": "pub fn area(w: i32, h: i32) -> i32 = w * h",
    "main.voyd": `use src::geometry::area
pub fn main() -> i32 = area(6, 7)`,
  },
});

if (project.success) {
  console.log(await project.run({ entryName: "main" })); // 42
}
```

A `source` string overrides the corresponding entry in `files`. In-memory
builds have no implicit disk lookup. To resolve `pkg::math`, provide a package
root such as `packages: { math: "vendor/math/src" }` containing `pkg.voyd`.

## Using a browser

Import `createSdk` and `grant` from `@voyd-lang/sdk/browser` with an ES
module bundler. Supply source strings or a file map. The engine needs
WebAssembly garbage collection and tail calls. For an editor like the
[playground](/playground/), create the SDK and compile inside a module worker
so the page can respond to input during compilation. Send the results your
UI needs back to the page. The browser entry has no HTTP listener.

This standalone browser module exports the result, `42`. You can import
`answer` from it to display the value on a page.

<!-- example: host.ts -->
```typescript
import { createSdk } from "@voyd-lang/sdk/browser";

const sdk = createSdk();
const result = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (!result.success) {
  throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
}

export const answer = await result.run({
  entryName: "double",
  args: [21],
});
```

## Running tests

Pass `includeTests: true` to compile tests from the entry module. The test
runner reports each result with its original title. Inspect `summary.results`
for individual failures and their source locations.

<!-- example: sdk.ts#tests -->
```typescript
const checked = await sdk.compile({
  source: `fn double(n: i32) -> i32 = n * 2

test "double"
  assert(double(21) == 42)`,
  includeTests: true,
});

if (checked.success) {
  const summary = await checked.runTests();
  console.log(summary.passed, summary.failed); // 1 0
}
```

Use `testScope: "all"` to include reachable modules. Compile unrelated
files as separate entries. To select a test, pass
`filter: test => test.title === "double"` to `runTests`.

## Debugging

For syntax alone, use `await sdk.parse({ file, source })`. To type check a
project without generating code, use `await sdk.check({ source })`. For
editor features such as finding definitions, use the dedicated analyzer.
In Node it runs synchronously, without loading the WebAssembly backend.

<!-- example: sdk.ts#analysis -->
```typescript
import { createAnalysisSession } from "@voyd-lang/sdk/analysis";

const session = createAnalysisSession();
const snapshot = session.analyze({ source: "fn answer() = missing()" });
console.log(snapshot.diagnostics[0]?.message);
session.clear();
```

Diagnostic spans use UTF-16 offsets, with the end excluded. Use
`source.slice(span.start, span.end)` on the indicated file to inspect a
reported expression. For an optimized build set `optimize: true` in the
compile request. Set `emitWasmText: true` to inspect `program.wasmText`.
Set `explainCosts: true` to see where the compiler emitted or avoided
work such as copying a value. Read `program.costs` on success. For observed
runtime counts, compile with `instrument: true` and call `program.measure`
with the same arguments as `run`.

## Host access

An [effect](language.md#effects) declares what a Voyd function may ask for.
A **grant** supplies a host implementation and permits a run to use it.
An ordinary run can compute, handle operations locally and run child tasks.
It starts without access to external services.

Here `output::Output` declares that `main` may request output. We give
`print` a destination by passing `grant.output` a JavaScript callback.
First we grant it to a single call. Then we create a **sandbox**, a reusable
set of grants and execution limits.

<!-- example: sdk.ts#output -->
```typescript
const message = await sdk.compile({
  source: `pub fn main(): output::Output -> void
  print("hello")`,
});

if (message.success) {
  const call = { entryName: "main" };
  const lines: string[] = [];
  const grants = [grant.output((text) => lines.push(text))];
  console.log(message.inspect(call).missing);
  await message.run({ ...call, grants });

  const sandbox = sdk.sandbox({
    grants,
    limits: { timeoutMs: 2000, maxTasks: 8, maxOutputBytes: 4096 },
  });
  console.log((await sandbox.inspect(message, call)).missing); // []
  await sandbox.run(message, call);
  console.log(lines.join("")); // two lines of output
}
```

Each run gets a fresh instance and budget. A sandbox keeps its grants fixed.
The first inspection lists `voyd.std.output.write` as missing. The sandbox
supplies it, so the second inspection returns `[]`. Inspection reads metadata
without running the program and includes conditional paths. The host checks
each actual operation at runtime.

A deadline runs the guest in a disposable worker and can stop a synchronous
loop. Browser policies must allow blob workers. Host callbacks still run in
the host's realm. Use trusted adapters, control the compiler inputs and
arrange a separate memory limit for untrusted workloads.

## Answering an operation

A grant can answer one operation by its exact ID. The program below
requests a value, continues with the answer and returns `42`.

<!-- example: sdk.ts#operation -->
```typescript
const counter = await sdk.compile({
  source: `@capability(id: "example.counter")
pub trait Counter
  fn read(self) -> i32

pub fn main(): Counter -> i32
  Counter::read() + 1`,
});

if (counter.success) {
  const read = grant.handler("example.counter.read", (control) =>
    control.resume(41),
  );
  console.log(await counter.run({ entryName: "main", grants: [read] }));
}
```

Return the token from `control.resume` once. A handler can return a promise
for the token. Pass `control.signal` to cancellable work. For ordinary
return values, a generated binding can handle resumption for you.

The **unstable** byte stream grants work independently of text. `grant.inputBytes((max, signal) => ...)` returns a nonempty `Uint8Array` of at most `max` bytes or a nullish value at EOF. `grant.outputBytes((bytes, signal) => ...)` accepts a whole chunk. Both callbacks may be asynchronous. Observe the `AbortSignal` and wait for each write to finish before resolving. See [streaming bytes](language.md#streaming-bytes).

For time operations, import `systemClock` from the SDK. Pass `grants: [grant.sleep(systemClock)]` for delays or `grants: [grant.clock(systemClock)]` for readings. The combined helper returns an array. Pass `grants: grant.time(systemClock)` on its own or spread `...grant.time(systemClock)` into a longer list.

The standard `grant.exit()` ends only the current run. Catch `VoydExit` from the SDK and read its signed `code` after cleanup. A custom `grant.handler(Exit.exit, ...)` can return `control.exit(code)` or `control.end(value)` for an ordinary result matching the entry type. The embedding process stays alive in either case.

## Cooperative cancellation

Use `const run = program.runManaged({ entryName: "main" })` on a successful
build that exports `main`. It returns a handle immediately. Save the handle
so another event can call `run.cancel("stopped")`. Await `run.outcome` to
receive the result or catch the cancellation.

In process, cancellation interrupts a pending operation. The outcome
settles after the run finishes its [`finally` blocks](language.md#cleanup-with-finally).
The host gives cleanup operations a separate live `control.signal`. Bound each
release operation with its own timeout. For example, a handler using `fetch`
can pass `AbortSignal.any([control.signal, AbortSignal.timeout(2000)])`.
A hard worker deadline or terminating an isolated worker can stop execution
before cleanup runs.

`VoydPanic.suppressed` and `CancelledRunError.suppressed` list additional
cleanup failures in order. A cancelled child still returns `Cancelled`. The
host reports its otherwise unobserved cleanup failures through
`onDetachedFailure` and the run's `detachedFailures`.

## Publishing a capability

If several hosts implement the same service, generate TypeScript bindings
from a public [trait](language.md#traits). This keeps the handler arguments
and return types in sync with Voyd. A capability ID identifies the group.
Each method has its own operation ID, including each overload.

<!-- example: database/pkg.voyd -->
```voyd
@capability(id: "example.database")
pub trait Database
  @operation(id: ".by_key")
  fn lookup(self, key: String) -> String
  @operation(id: ".by_id")
  fn lookup(self, id: i64) -> String
```

Save the trait in `src/pkg.voyd`. From the checkout root, generate
the TypeScript descriptors and handler types.

```bash
node apps/cli/bin/vt.js generate bindings ./src --out generated/grants.ts
```

Compile the generated file with your TypeScript project so the import
below resolves to `generated/grants.js`.
The relative ID `.by_key` expands to `example.database.by_key`.
For a unique method, omitting `@operation` appends the method name. Keep
explicit IDs stable when publishing overloads or renaming methods.

<!-- example: sdk.ts#handlers -->
```typescript
import { Database, type DatabaseHandlers } from "./generated/grants.js";

const handlers: DatabaseHandlers = {
  lookupByKey: (key) => key.toUpperCase(),
  lookupById: (id) => String(id),
};
const byKey = Database.lookupByKey(handlers.lookupByKey);
const all = grant.capability(Database, handlers);
```

Pass either `grants: [byKey]` or `grants: [all]` to a run. A full grant
covers exactly the methods in the generated descriptor. For direct control
over cancellation and resumption, use `grant.handler(Database.lookupByKey, fn)`.

## Granting an adapter

A [function marked `@external`](language.md#javascript-and-external-packages)
has no Voyd body. A **provider** supplies its implementation for a platform.
An **adapter** connects the declared interface to that provider. Generating
an adapter with `node apps/cli/bin/vt.js generate adapter ./src` produces
typed provider bindings and individual function selectors in `grants.ts`.

Use `grant.external(selector, provider)` to approve one method with no
required capabilities. `grant.adapter(provider)` selects all methods with
empty effect rows. Approve additional requirements explicitly with
`capabilities` for platform methods. A portable component needs the actual
handlers in that method's nested `grants` list. The program and sibling
methods receive no access to those handlers. JavaScript providers execute
with the host's own privileges.
