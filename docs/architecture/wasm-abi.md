# Embedding a Voyd module

Voyd emits a WebAssembly module that owns its values, code, handlers and suspended computations. The engine needs WasmGC, reference types, tail calls, bulk memory and sign extension. Release builds can also use multivalue returns. The host supplies services and scheduling. Execution needs no JavaScript engine, stack switching, exception handling, WASI, exported table or public linear memory.

The [metadata contract](../../packages/lib/src/lib/abi.ts) is UTF-8 JSON in a single `voyd.2` custom section. The [export signatures](../../packages/lib/src/lib/wasm-exports.ts) describe parameter types followed by the result. Recompile artifacts from earlier section versions. The external package adapter contract has its own version.

Treat a composite `TypeId` as a key into that artifact’s `types` table. Spellings for tuples, functions and aliases can differ between compiler versions. Read entry requirements from `artifact.requirements` or the SDK’s `inspect` method. Grant access using the published capability and operation IDs. Inferring IDs from type names or a displayed effect row can give a different result for a renamed or explicitly identified capability.

## Try it

Run `node apps/cli/bin/vt.js build example.voyd --out /tmp/example.wasm`. Instantiating that file with an empty import object and calling `main()` yields the native `i32` value 42. Use `--abi` to see the corresponding metadata.

Run the same file with `voyd run /tmp/example.wasm --runtime native`. The [native host](../../native/README.md) links typed Wasmtime functions generated from the public signatures, retains guest handles across waits and supports explicit grants for effectful entries.

Try the file directly on Wasmtime using the [Python environment](../testing/README.md) from the portable test setup. This uses a native store with stack switching disabled.

```sh
/tmp/voyd-engine/bin/python - <<'PYTHON'
from wasmtime import Config, Engine, Instance, Module, Store

config = Config()
config.wasm_function_references = True
config.wasm_gc = True
config.wasm_tail_call = True
config.wasm_stack_switching = False
config.wasm_exceptions = False
engine = Engine(config)
module = Module.from_file(engine, "/tmp/example.wasm")
assert not module.imports
with Store(engine) as store:
    app = Instance(store, module, [])
    print(app.exports(store)["main"](store))
PYTHON
```

For an operation that yields, the following ESM example uses the SDK to compile. It drives the resulting module through ordinary WebAssembly calls. Run it from an installed, built checkout with Node 26.

```js
import { createSdk } from "@voyd-lang/sdk";

const build = await createSdk().compile({
  source: `@capability(id: "example.counter")
pub trait Counter
  resume fn read(self) -> i32

pub fn main(): Counter -> i32
  Counter::read() + 1`,
});
if (!build.success) throw new Error(JSON.stringify(build.diagnostics));
const module = new WebAssembly.Module(build.wasm);
const w = new WebAssembly.Instance(module).exports;
const request = w.main();
if (w.$status(request) !== 1) throw new Error("Expected a request");
const site = build.artifact.sites[w.$site(request)];
if (site.operation?.id !== "example.counter.read" || site.type !== "i32") {
  w.$cancel(request);
  throw new Error("Operation denied");
}
const result = w.$resume(request, w["$box.i32"](41));
if (w.$status(result) !== 0) throw new Error("Expected a final result");
console.log(w["$unbox.i32"](result)); // 42
```

A production driver checks each outcome in a loop. A wait can finish immediately or much later. The driver can do other work in between. An outstanding request remains the host's responsibility until it resumes or cancels it.

## Calling convention

1. Read `artifact.exports[entryName]`. Look up `signature.wasmName ?? entryName` in the instantiated module. A quoted name can collide with a runtime helper, in which case the metadata supplies a distinct name. Only public application and selected test entries are exported alongside runtime helpers. The separate `functions` map describes internal targets for callback dispatch and debugging. Its keys are not entry names.
2. Pass `i32`, `i64`, `f32` and `f64` natively. `u32` and `u64` use the corresponding integer lanes with all bits preserved. Interpret the result using the signedness in the signature. Pass Booleans as `i32` zero or one. Other inputs use opaque `eqref` values. A direct entry returns its declared Wasm result, with no result for `void`.
3. A signature marked `suspending` always returns one `eqref`. This is either a completed boxed value, including null for `void`, or a request. A locally handled operation can finish entirely in the module. The source-level effect row alone does not determine this calling convention.
4. Read `$status(outcome)`. Zero means the outcome **is** the completed value. One means the outcome is a live request. Two means a request has already been consumed. Modules without suspendable functions omit the request exports.

| Operation | Meaning |
| --- | --- |
| `$site(request)` | Index into `artifact.sites`. Inspect `op`, the operation contract, input types, result type and source span. |
| `$args(request)` | Opaque vector. Read its length with `$len` and each boxed operand with `$at`. |
| `$resume(request, answer)` | Consume the request and continue until the next outcome. Supply a boxed value for the declared result. |
| `$cancel(request)` | Hard release of a live request. This skips guest cleanup. For cooperative cancellation use the [cleanup protocol](#failure-and-cleanup) when present. |
| `$pending(request)` | Count enclosing local resumable clauses for diagnostics. This walks the saved stack. |
| `$fork(request)` | For a spawn or detach request, start its child once and return the child's first outcome. The parent request stays live until answered with an opaque task handle or cancelled. |
| `$taskResult(site, status, payload)` | Construct an await result for a completed value, error message or cancellation. The status values are 0, 1 and 2 respectively. |

Keep each handle with its originating instance. A second use or consumption in a different instance traps. An invalid primitive reply traps before consumption, leaving the request available for correction or cancellation. A trap inside resumed user code has already consumed the request. Check the status before cancelling after a failed resume. Never take a request twice. A host that terminates a computation with its own answer must dispose of its outstanding request and drive any cleanup to completion.

## Values and imports

`artifact.strings` maps integer tokens to text. Index zero is the empty string. Tokens are local to a compiled module. `$kind` classifies a value and `$type` gives its type token. Use `$box.i64`, `$unbox.i64` and the other per-scalar accessors for boxed operands. `$box.u32` and `$box.u64` create distinct unsigned scalar tags. Read them with `$unbox.i32` and `$unbox.i64` and interpret the bits as unsigned. Strings, slices and byte values use packed bytes with explicit bounds. Read a view through `$byteLen` and `$byte`. Construct a fresh buffer with `$bytes` and `$storeByte`, then call `$text(type, buffer, start, length)`. An embedder must validate encoding, bounds, aggregate shapes and scalar ranges before passing data to trusted accessors. The JS host uses the [data plan](data-interop.md) for this check.

For bulk transfers, `$byteSnapshot(value)` returns a fresh packed WasmGC `(array (mut i8))` containing exactly the visible bytes of the supplied view. The native host can use Wasmtime slice operations on this array. Embedders can fall back to per-byte accessors when the snapshot export is absent.

The optional `$byteCopy(value, buffer, from, count)` copies a range of that view to offset zero of a scratch array made with `$bytes`. Byte offsets are relative to the view. Negative ranges, reads outside the view and writes past the destination trap. The JS host uses a single page of guest scratch space per large result and transfers chunks through an import-free helper. No application memory or writable alias to a string is exposed. Check the public entry names in older modules before using an optional accessor. A quoted entry with the same Wasm name belongs to the application.

Applications with synchronous externals can export three additional projections. `$recordField(record, name)` reads a field by its name token from a concrete record without calling trait methods. `$unit(type)` constructs an empty record and `$record1(type, name, value)` constructs a single-field record. These are optional accelerators for the ordinary key and value vectors. Once a key vector is passed to `$record`, treat it as immutable. Records of the same layout may share that vector within one instance. Native references must stay rooted in their originating store and scope.

The module keeps closure captures, trait witnesses, writable places and table storage private. First-class targets use a function token and a vector containing captures followed by arguments. `$apply` returns an outcome. `$sync` enforces a synchronous callback boundary. Only functions referenced by closures, runtime dispatch, initializers or type witnesses have dynamic table entries. The linker omits accessor groups that cannot be used by the module.

There is one optional import, `voyd.external(site: i32, args: eqref) -> eqref`. It exists for a linked synchronous `@external` declaration. For example, a key witness or data conversion can synchronously call a granted adapter. The embedder checks the interface, exact signature and capability list before servicing a call. An external declaration with effects returns a request. Tasks, web services and other unhandled operations also use requests. Pure language values, text, reflection, MessagePack, JSON, local handlers and closures execute inside Wasm.

## Prepared callbacks

Release builds may set `artifact.functions[target].callback` on closures that can cross the host boundary. This optional `voyd.2` extension preserves the ordinary token and argument-vector path. Hosts that lack support for the metadata version can ignore it. The JS adapter API exposes `ctx.prepareCallback?.(closure)`. It returns `undefined` when the host cannot certify this closure and instance. A prepared callback's `invoke(args)` accepts the same values as `ctx.invoke(closure, args)` and completes synchronously.

Version 1 requires an empty outward effect row, a non-suspending call graph and an instance without synchronous adapter imports. Callers must check cancellation and separately account for any work surrounding the call. The web SDK can complete GET and HEAD requests on the listener turn when both conversions are synchronous and contain no custom DTO hooks. Request bodies, custom adapters and asynchronous operations retain the usual request scope.

The optional `callback.scalar` names an auxiliary Wasm export. Its spelling is private. Read the name from metadata. The first argument is the opaque `eqref` returned by `$captures` for this closure, holding exactly `callback.captures` leading parameters. Keep it in the same instance. Remaining arguments and results follow the [shared traversal](../../packages/lib/src/lib/scalar-entry.ts).

- After captures, accept zero or one source argument. The result and any input must be a scalar or a tree of required public record or object fields. Traverse `artifact.types[type].fields` depth first in metadata order. Each input or result tree is limited to 64 nodes and eight levels below the root. Custom conversions, optional fields and recursive shapes use the ordinary ABI.
- Pass `i32`, `f32` and `f64` natively. Pass `bool` as `i32` with exactly 0 or 1. Validate ranges before the call. A single result uses one Wasm result. Multiple results use the multivalue convention.
- In JS, `prepared.scalar.inputs` and `prepared.scalar.results` describe the field paths and types. Bind by path because two source aliases can use different field orders. `prepared.scalar.invoke(numbers)` always returns a list. Never retry with a different entry after invocation. A callback may have updated a captured reference before failing.

Direct record layouts and unboxed arrays stay inside Wasm. Use `$keys`, `$values`, `$size` and `$item` exactly as for an unoptimized artifact. Accessor results can be freshly materialized projections. Their identity is private.

### Resumable request callbacks

A second optional entry, `artifact.functions[target].request` version 1, separates typed arguments and result projection from the decision to suspend. It can coexist with `callback` on a closed handler that takes arrays. The host may always use `$apply` instead. The compiler retains the original signature, operation sites and capture vector. The JS host offers `ctx.prepareRequestCallback?.(closure)` to bind these entries to one instance. It declines synchronous contexts, instances with synchronous adapter imports, unknown versions and mismatched captures.

1. Use [`requestPlan`](../../packages/lib/src/lib/scalar-entry.ts) with `request.captures`. It uses the scalar traversal above and additionally permits arrays in the input. An element must be a scalar or a fixed tree of required public scalar fields. Its paths start at the element. The element shares the input's 64-node budget. Nested arrays and arrays in results stay on the ordinary ABI.
2. Read the export names from the entry. For each array, allocate a fresh `$vec(length)` in the same instance. Initialize every zero-based index exactly once with `writers[i](vector, index, ...elementScalars)`. The writer constructs the row in Wasm, including its nested records. Supply an empty vector for an empty array. The embedding owns the vectors only during initialization and relinquishes them when starting the callback.
3. Call `start(captures, ...scalarInputs, ...vectors)` once. Use the usual outcome protocol for a suspending signature. Service each request under the current request's grants. On cancellation use the [cleanup protocol](#failure-and-cleanup). A closed entry returns the boxed answer directly.
4. Invoke `project(answer)` exactly once on the final answer. Its native results use the same order as `callback.scalar`. Neither an operation handle nor a cancelled continuation is an answer. A trap, invalid reply or failed projection ends that invocation. Never retry user code through another entry.

The native web host can decode a required JSON body directly into the scalar layout when it is the only request field. It checks the full document, required fields, uniqueness and lane types before writing a vector or calling a handler. A mismatch or an escaped field name goes through the standard JSON parser for decoded-key checks and precise diagnostics. No fallback is allowed after guest execution starts.

The JavaScript binding accepts `invoke({ grants, lifetime }, numbers, arrays?)`. Each array argument is a flat list of scalars in row order. The binding validates the width and primitive values before calling a writer, keeps the vectors private and returns the final scalar list directly or via a promise. Use `await` for either form. A host can use the same binding for an ordinary closed scalar entry. The web SDK manages these details for application authors.

Only the continuation backend defines how to start and resume a suspended computation. A host stores opaque outcomes across waits. It needs no frame offsets, implicit current request, scratch buffer or JavaScript stack switching.

## Failure and cleanup

On a trap, inspect `$panicSite()`. A nonnegative index marks a Voyd panic. Read `$panicMessage()` as a string and use the site's span. Preserve an unmarked engine trap or host exception as such. Save the error before clearing the panic state. In a module without cleanup, use `$resetPanic()` before reentry after a trap or throwing import and `$cancel(request)` to abandon a live request.

Modules that need unwindable cleanup supply five optional exports together. Each return from `$abandon`, `$unwindPanic` or `$resume` is an ordinary outcome. Keep the pending failure on the host while servicing further waits.

| Export | Driver action |
| --- | --- |
| `$cleaning(request) -> i32` | A nonzero result means this wait belongs to cleanup. Use the same grants with an independent cancellation signal and explicit I/O bounds. |
| `$abandon(request) -> eqref` | Consume a live body wait on cooperative cancellation or service failure. Drive cleanup from the returned outcome. |
| `$cancelAfter(request)` | For a cancelled owner and a shielded wait, mark cancellation for delivery after the outermost active cleanup. Answer the current wait normally. |
| `$detach() -> eqref` | After reading a panic, detach the active stack, keep it rooted and call `$resetPanic()`. Other tasks' parked stacks remain intact. |
| `$unwindPanic(stack) -> eqref` | When the detached stack is non-null, start or continue unwinding. Repeat the trap protocol if another cleanup panics. |

An armed frame becomes a pending outcome **before** cleanup starts. The stack retains enclosing handlers, remaining finalizers and the point at which to deliver a saved value or exit. Once a failed operation's scope is consumed, release its loans and initializer guards. A handler returning without resuming drives the same unwind up to its own prompt. Synchronous bodies and cleanup use direct branches where possible. A potentially panicking body retains a guard until the saved outcome is ready.

Keep the first panic or cancellation primary and attach any later failures in execution order. The Rust runtime exposes `CleanupFailure` with `primary` and `suppressed`. Signal `Grants::cancellation()` and await the run to drain guest cleanup. Dropping a driver future or terminating the engine is a hard stop.

Instrumentation adds `$metric.*` exports. The live count includes user frames saved in requests. It excludes administrative handler markers. A tail transfer releases the caller after evaluating its operands. The [measurement guide](runtime-values.md) describes the storage counters.

## Native verification

After changing the shared ABI, runtime exports or VX policy, run
`node scripts/native/abi.mjs` with rustfmt available. Review the generated
Rust bindings. `npm run test:native` checks them and exercises the Rust host.

Run `npm run test:portable` with [the test environment](../testing/README.md). The runner compiles the executable conformance cases and native test files through the SDK, exits Node and instantiates the same bytes in Wasmtime with stack switching and exceptions disabled. These programs must be import-free. A separate fixture links the one optional adapter and exercises both calling conventions. A failed constant initializer retries after cleanup and the successful result is cached. It keeps a request live during an independent cancellation and a panic inside another resumption, then finishes the original call.

[The Python driver](../../scripts/portable/run.py) checks the operations used by these fixtures. Its [small Wasm bridge](../../scripts/portable/driver.wat) holds opaque references for Python's scalar binding. [The adapter bridge](../../scripts/portable/external.wat) calls a native scalar function via the guest's own accessors. A full embedding supplies its own scheduler, host grants and data conversion. The test driver implements only the exercised services.

Guest data can contain cycles through explicit `Ref` values. Choose a tracing collector or bound the lifetime of stores for workloads that retain such cycles. The tested Wasmtime 51 default collector retained self-referencing guest records in a long-lived store. Compiler-created continuation ownership links are cleared on consumption.

## Local control flow

A prompt holds a body closure and the clause closures in operation-ID order. The nearest matching operation runs its clause with the outer handlers visible. A tail clause supplies the operation result directly. A resumable clause receives a one-shot token. Resuming it redirects the body's answer to the clause. A clause that returns without resuming unwinds the suspended body. A final resume can reuse the same prompt.

An installed `with` receiver has a readers-or-writer guard. Moved and suspended calls keep their own guards. A `Ref.update` callback must complete synchronously. A nested wait or an explicit `resume` during the update raises a located panic. A local tail handler can finish synchronously.

Child tasks inherit fresh prompt destinations. Each child snapshots the current ordinary clause captures, preserving sharing between its own references to a lexical cell. Explicit `Ref` identity and the guarded receiver of an enclosing `with` remain shared. An inherited resume may replace a child's answer. The runtime checks compatible answer types when the child actually requests that operation.

A lexical `return`, `break` or `continue` from a lifted body unwinds to the saved delimiter and delivers a private tagged result. Generated code tests and unwraps that result at the lexical destination. The [compiler boundary](codegen-semantics-boundary.md) explains the continuation implementation and the replacement contract for a future backend.

## Operation identity

Handlers and requests use the same ID derived from the specialized declaration.
On a trait marked `@capability(id: "example.reader")`, a unique instance
method named `read` gets the ID `example.reader.read`. An explicit relative
ID such as `@operation(id: ".by_key")` expands to `example.reader.by_key`.
Pin IDs before renaming public methods or adding overloads.

An explicit `@operation(id: "example.reader.read")` keeps that ID for a
non-generic operation. Specialization appends the trait's type arguments
followed by the method's type arguments, as in `example.reader.read<i32>`.
Hosts can grant each specialization independently.

Overloads and operators without explicit IDs use signature-derived IDs.
This is also the default for unannotated traits and legacy `@effect` traits.
The compiler uses the capability ID (or the qualified trait name), the
operation name and the declared inputs in order.
For example, `example.reader<i32>::read(offset:i32)` and
`example.reader<i32>::read(limit:i32)` identify different overloads.
Type arguments follow their respective owner or method name. A positional
input has no label, and `?` precedes the type of an optional input. The
receiver, local parameter names and inferred effects of supplied callbacks
do not participate. The source label remains available for diagnostics.

The compiler reserves `voyd.std` and `voyd.web` capability and operation IDs
and their dotted descendants for bundled modules. A versioned external
interface identifies one concrete signature per function name. Adapter
schemas support scalars, arrays, public records and nominal unions, including
custom data representations. Use a named record for tuple data. Recursive
adapter schemas require a future ABI version.

## Host grants and lifetime

The optional `artifact.requirements` map lists possible capability IDs,
operations, external functions and platform services by exported entry name.
HTTP registration contributes to the entry's startup requirements. The
entry's optional `request` field lists the union of its route callbacks'
requirements. A handler's captured values are still constructed at startup.
Entries with empty requirements can be omitted. The SDK uses this information
for inspection. The CLI narrows explicitly selected providers to relevant
methods before loading implementations. Metadata cannot grant access.
Check the actual request against the current grants at every host call.

The [host contract](../../packages/js-host/src/contract.ts) supplies `Context`,
`Closure`, `Place` and primitive types. The [package guide](../../packages/js-host/README.md)
describes public execution, DTOs, grants and isolation limits.

- The JavaScript host selects a handler by exact operation ID. The
  [conformance adapter](../../tests/conformance/src/current-compiler-adapter.ts)
  resolves fixture labels before granting those IDs. Clock grants supply
  ordinary standard time operations.
  External calls require one matching adapter for the interface, an exact
  typed contract and every declared capability. Entry points, handlers and
  adapters share the same data conversion and validation layer.
- A managed run owns a task group. Each task joins its attached children
  and propagates unobserved failures. If the owner finishes and a child
  fails without a live observer, its siblings are cancelled before joining.
  Cancelling a pending observer releases its claim. The group joins detached work and
  reports its failures separately. Cancellation propagates through abort
  signals. A cancelled foreign wait detaches its promise callbacks from
  the suspended stack, even if the foreign promise never settles.
- A request has explicit grants and a lifetime tied to its connection and
  server. Code that can suspend or observe capabilities runs in a separate
  task group. Its root and group share a cancellation boundary. Children
  can still be cancelled independently. Internal waits subscribe to closure
  and cancellation even when the handler never reads `control.signal`.
  Reading that property returns the same platform signal for the task.
  An explicitly revocable request grant binds its signal up front to
  preserve the first cancellation reason.
- Parsing and validating plain scalar fields requires no user code.
  Custom conversions, rendering and general callbacks retain the request
  scope. Closed callbacks cannot acquire grants or create children.
