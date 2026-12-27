# Using the SDK

The SDK compiles Voyd source and invokes an exported function by name. In a
browser, use `@voyd-lang/sdk/browser` and run the compiler in a module worker
so large programs keep the interface responsive. The TypeScript examples
below share one `sdk` instance and use ES modules.

```typescript
import { createSdk } from "@voyd-lang/sdk";

const sdk = createSdk({ compilerCache: "memory" });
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

## Running tests

Pass `includeTests: true` to compile tests from the entry module. The test
runner reports each result with its original title. A failure leaves the
other results available for inspection.

```typescript
const checked = await sdk.compile({
  source: `fn double(n: i32) -> i32 = n * 2

test "double":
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

Diagnostic spans use JavaScript string offsets. Use
`source.slice(span.start, span.end)` on the indicated file to inspect a
reported expression. For an optimized build set `optimize: true` in the
compile request. Set `emitWasmText: true` to inspect `program.wasmText`.

## Host access

An ordinary run has no external grants. The program can still compute,
handle operations locally and run child tasks. Use a direct grant for one
invocation, or reuse a sandbox for several programs.

```typescript
import { grant } from "@voyd-lang/sdk";

const message = await sdk.compile({
  source: `pub fn main(): output::Output -> void
  print("hello")`,
});

if (message.success) {
  const call = { entryName: "main" };
  const lines: string[] = [];
  const grants = [grant.output(text => lines.push(text))];
  console.log(message.inspect(call).missing);
  await message.run({ ...call, grants });

  const sandbox = sdk.sandbox({
    grants,
    limits: { timeoutMs: 2000, maxTasks: 8, maxOutputBytes: 4096 },
  });
  console.log((await sandbox.inspect(message, call)).missing); // []
  await sandbox.run(message, call);
}
```

Each run gets a fresh instance and budget. A sandbox keeps its grants fixed.
Inspection reads metadata without running the program. It can report
conditional calls. The host checks the actual operation each time.

A deadline runs the guest in a disposable worker and can stop a synchronous
loop. Browser policies must allow blob workers. Host callbacks still run in
the host's realm. Use trusted adapters, control the compiler inputs and
arrange a separate memory limit for untrusted workloads.

## Cooperative cancellation

For an in-process managed run, `run.cancel(reason)` or an abort signal interrupts
a body wait. The outcome settles after the run finishes its `finally` blocks.
The host gives cleanup operations a separate live `control.signal`. Bound each
release operation with its own timeout. For example, a handler using `fetch`
can pass `AbortSignal.any([control.signal, AbortSignal.timeout(2000)])`.
A hard worker deadline or terminating an isolated worker can stop execution
before cleanup runs.

`VoydPanic.suppressed` and `CancelledRunError.suppressed` list additional
cleanup failures in order. A cancelled child still returns `Cancelled`. The
host reports its otherwise unobserved cleanup failures through
`onDetachedFailure` and the run's `detachedFailures`.

## Answering an operation

A grant can answer one operation by its exact ID. The program below
requests a value, continues with the answer and returns `42`.

```typescript
const counter = await sdk.compile({
  source: `@capability(id: "example.counter")
pub trait Counter
  fn read(self) -> i32

pub fn main(): Counter -> i32
  Counter::read() + 1`,
});

if (counter.success) {
  const read = grant.handler("example.counter.read", control => control.resume(41));
  console.log(await counter.run({ entryName: "main", grants: [read] }));
}
```

Return the token from `control.resume` once. A handler can return a promise
for the token. Pass `control.signal` to cancellable work. For ordinary
return values, a generated binding can handle resumption for you.

## Publishing a capability

Use a trait for a contextual contract. A stable capability ID identifies
the group. Each method has its own operation ID.

```voyd
@capability(id: "example.database")
pub trait Database
  @operation(id: ".by_key")
  fn lookup(self, key: String) -> String
  @operation(id: ".by_id")
  fn lookup(self, id: i64) -> String
```

Save the trait in `src/pkg.voyd`. Run
`voyd generate bindings ./src --out generated/grants.ts` to create the
TypeScript descriptors and handler types. Compile the generated file with
your TypeScript project so the import below resolves to `generated/grants.js`.
The relative ID `.by_key` expands to `example.database.by_key`.
For a unique method, omitting `@operation` appends the method name. Keep
explicit IDs stable when publishing overloads or renaming methods.

```typescript
import { Database, type DatabaseHandlers } from "./generated/grants.js";

const handlers: DatabaseHandlers = {
  lookupByKey: key => key.toUpperCase(),
  lookupById: id => String(id),
};
const byKey = Database.lookupByKey(handlers.lookupByKey);
const all = grant.capability(Database, handlers);
```

Pass either `grants: [byKey]` or `grants: [all]` to a run. A full grant
covers exactly the methods in the generated descriptor. For direct control
over cancellation and resumption, use `grant.handler(Database.lookupByKey, fn)`.

## Granting an adapter

A bodyless `@external` function uses a package adapter. `voyd generate adapter`
produces typed provider bindings and individual selectors in `grants.ts`.
Use `grant.external(externals.lookup, provider, { capabilities: [DbRead] })`
to grant one platform method. Use `grant.adapter(provider)` to select a
provider's pure functions. Pass portable handlers explicitly in the method's nested
`grants` list. The program and other methods receive no access to them.
