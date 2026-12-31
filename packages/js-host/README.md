# @voyd-lang/js-host

Run Voyd WebAssembly modules in JavaScript on an engine with WebAssembly GC
and tail calls, such as Node 26. Voyd keeps objects and suspended frames
inside the module. The host schedules tasks, supplies explicit grants and
converts values at the JavaScript boundary. A wait returns a one-shot request.
A handler may answer immediately or return a promise. The host calls the
same instance again to resume or cancel the pending work.

## Run an entry point

The SDK compiles Voyd and delegates to this package. Use the host directly with
compiled bytes or a reusable `WebAssembly.Module`. Every call creates a fresh
instance, including its constants and task group.

```ts
import { createSdk } from "@voyd-lang/sdk";
import { grant, runWasm } from "@voyd-lang/js-host";

const program = await createSdk().compile({
  source: `
@capability(id: "example.lookup")
pub trait Lookup
  @operation(id: "example.lookup.read")
  fn read(self, key: i32) -> i32

pub fn main(key: i32): Lookup -> i32
  Lookup::read(key) + 1
`,
});
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));

const answer = await runWasm({
  wasm: program.wasm,
  entryName: "main",
  args: [40],
  grants: [
    grant.handler("example.lookup.read", async (control, key) => control.resume(key + 1)),
  ],
});
console.log(answer); // 42
```

`args` and the resolved result use the entry's declared data types. Use
booleans for `bool`, `bigint` for `i64`, `Uint8Array` for `Bytes` and ordinary
records for data objects. A named union uses a `$variant` discriminator alongside
its fields. Set `argsFormat: "json"` for parsed JSON arguments with decimal
strings for `i64` and canonical base64 for `Bytes`. Use `encodeJson(result)`
to serialize a host result with the same conventions.

## Grant host operations

- Use `grant.operation(binding, fn)` to receive the operation's arguments
  and return a value or a promise.
- Bind a continuation handler to a stable operation ID or a generated
  operation with `grant.handler`. Its first argument supplies `operation`,
  `span`, `signal` and one-shot response methods. Subsequent arguments are
  the operation's validated host values.
- Return the exact token from `control.resume(value)` to continue. Tail
  operations also accept `control.tail(value)`. Use `control.end(result)`
  to complete the public entry and cancel remaining work in its run. A handler
  may return a promise for its token. Pass `control.signal` to cancellable I/O.
- A single `grant.sleep(systemClock)` supplies delays and scheduling. A single `grant.clock(systemClock)` supplies readings.
- Use `grants: grant.time(systemClock)` for standard time operations. Spread the returned grants when combining them with other grants. For tests,
  bind `grant.time(clock)` to a clock created with `createDeterministicRuntime()`.
  Advance it with `advanceBy(ms)`,
  `advanceTo(ms)` or `runUntilIdle()`. Equal deadlines wake in FIFO order.
- Use `grant.external(selector, provider, { capabilities, grants })` for one
  external or `grant.adapter(provider, { functions, capabilities, grants })`
  for a group. Portable providers only receive their delegated handlers.
  Use `inspectArtifact(readArtifact(module))` to see possible requests.
  Low-level host extensions can
  supply trusted `primitives` to handle platform requests such as web routing.

The host grants no ambient I/O. Treat adapters, handlers, extension code and
compiled Wasm as trusted. Run untrusted workloads in a separate worker or
process with resource limits. Cooperative cancellation cannot interrupt a
CPU-bound Wasm loop or force third-party JavaScript to stop. The SDK provides
worker execution and deadlines. This in-process host rejects those options.

## Prepare a closed callback

A trusted primitive receiving a Voyd closure can call
`const prepared = ctx.prepareCallback?.(closure)` once. If available,
`prepared.invoke(args)` accepts the usual host values and completes
synchronously. Otherwise use `ctx.invoke(closure, args)` in the normal
execution context, including any required task and grants.

For a compatible signature, `prepared.scalar` also provides input and output
slots with field paths and numeric types. Match both lists against the host's
schema before choosing this entry. Pass one number per input slot, using
`0` and `1` for booleans. `prepared.scalar.invoke(numbers)` returns one list
of result numbers, even for a single scalar. The instance keeps the captures.
Do not retry a failed call through another entry. A callback can update a
shared reference before raising a panic. See the [ABI](../../docs/architecture/wasm-abi.md)
for the versioned contract.

## Observe a run

`runManaged(options)` accepts the same options as `runWasm(options)`. It returns
a handle immediately. Await `handle.outcome`, call `handle.cancel(reason)` or
pass an `AbortSignal` in `options.signal`. The `handle.stats()` snapshot reports
active tasks, total spawned tasks and pending continuations. The run joins
attached and detached tasks. An unobserved attached failure fails the owner.
A task inherits the surrounding handlers. Its clauses see a private copy
of ordinary variables as of task creation. Use `Ref` to communicate changes
to the parent. A receiver installed with `with` retains its access guard.
Detached failures appear in `handle.detachedFailures` and the optional
`onDetachedFailure` callback.

`VoydPanic`, `VoydDataError`, `UnhandledCapabilityError` and `CancelledRunError`
distinguish program panics, data validation, denied operations and cancellation.
Panics and denied operations carry a source span. Host exceptions and Wasm
traps propagate independently.

For modules compiled with instrumentation, `measureWasm(options)` resolves to
the entry value and counters for live frames and collection storage.
