# Wasm runtime boundary

The shared types in [abi.ts](../../packages/lib/src/lib/abi.ts) describe
the `voyd.1` JSON custom section. A run gets a fresh instance. Multiple runs
may reuse a module and its immutable decoded metadata. Every Voyd body,
including callbacks and initializers, executes in Wasm. The host receives
function signatures and call sites without compiler syntax or inference state.

## Calling convention

Public exports take native scalars and references. Wasm represents `bool` as
`i32`, and host code sees a Boolean. The `voyd.root()` import supplies a public
entry's context. Internal exports have generated names beginning with `$` and
take an initial `externref` context followed by captures and ordinary parameters.
The ABI requires no linear memory export.

Synchronous standard library intrinsics use `voyd.native.<operation>` with
the invocation context, an `i32` site index and operands in their Wasm types.
One operation can be imported at several signatures. The site records the
types needed to distinguish `bool` from `i32`. The host only links these imports
to known synchronous implementations. String literals use `voyd.string(ctx, site)`.

The general primitive import in the `voyd` namespace takes a context, an `i32` site
index and a WasmGC array of boxed arguments in source order. It returns an
`externref`. Wasm reads the result using its static type and discards void.
The host reads arguments through `$len(pack)` and `$at(pack, index)`. Paired
`box_*` and `unbox_*` imports handle `i32`, `i64`, `f32`, `f64` and `bool`.
A site records its span, argument and result types, and primitive-specific
literals. The `panic(ctx, siteIndex)` import throws a located `VoydPanic`.

Instrumented functions call `enter(ctx)` and `leave(ctx)`. The host tracks
frames per invocation and sums them across suspended stacks. An unwinding
invocation releases its own outstanding frames. A reused tail frame remains
live without an additional increment.

## Values and dispatch

- Record fields live on objects with a null prototype. A symbol carries
  nominal identity. The host refines erased library variants such as `Ok`,
  `Err` and `Some` using the producing site's specialized result type.
  Tuples and arrays use JS arrays, and bytes use `Uint8Array`. Value copies
  preserve snapshot semantics. A storage location exposes `get` and `set`.
  A field lens reads its parent again on write to preserve sibling updates.
- A closure pairs the target export ID with its capture array. The `invoke`
  primitive passes captures before arguments. A `constant` site identifies a
  closed initializer by export ID. Reads share one successful initialization
  per instance. Concurrent readers wait for the pending result, a dependency
  cycle panics, and failure removes the pending entry. The initializer has
  its own local handlers and can use explicitly granted pure external
  adapters. It receives no ambient effect capabilities.
- The `trait` primitive boxes a concrete value and its static type ID as a
  witness. This distinguishes integral floats from integers and a union's
  own implementation from an individual variant's implementation. `dispatch`
  selects the implementation from `site.targets` using the witness. Mutable
  methods receive a lens onto the payload. Whole-receiver replacement inside
  the method keeps its witness. Assigning a new trait value replaces both.

## Suspension and control flow

Both producer and host use `maySuspend` from the shared ABI. For each such
import, Wasm checks `sync(ctx)` and selects either `sync_<op>` or `<op>`.
The latter binds via `WebAssembly.Suspending` on JSPI engines. Callback
exports run through `WebAssembly.promising` on this path. A synchronous
critical section propagates to nested callbacks, enters direct exports,
and rejects any attempt to wait. This lets a synchronous handler run inside
`Ref.update` while preventing a live shared update across suspension.

A `prompt` takes a body closure followed by clause closures in `site.names`
operation-ID order. The nearest matching `perform` calls its clause in the
parent handler context. A tail clause returns the operation result directly.
A resumable clause receives a one-shot continuation preceding the arguments.
The body waits on the operation's answer. Calling `resume` redirects the
body's completion to the clause and resolves that answer. The clause's final
value then goes to the previous completion destination. Returning without
resuming unwinds the suspended body before delivering the clause result.

A `with` site has the same closure order. Its methods capture an installed
receiver and take ordinary operation arguments. Readers and exclusive writers
share an access guard across tasks until their method invocation settles.
Child tasks inherit handlers with fresh prompt destinations. At spawn or
detach, each inherited clause takes a snapshot of its ordinary captures.
The child's nested clauses referring to the same lexical cell share one
private copy. This keeps active or expired loans out of the child. Explicit
`Ref` identity and the guarded receiver of an enclosing `with` remain shared.

A child can use an inherited tail operation regardless of its result type. An inherited
resumable operation can replace the child's answer, so it requires the
enclosing prompt and the child to return the same type. If they differ, the
runtime raises a located panic when the child asks for that operation. A local
handler in the child gives the continuation its own answer type.

For lexical exits from a lifted body, `escape` throws a private signal carrying
`return`, `break` or `continue` and an optional value. A `prompt` or `with`
marked `delimited` catches that signal after unwinding. Generated code tests
`is_escape` and extracts `escape_value`, which also accepts normal values.
Panics, cancellation and abandoned resumptions follow distinct paths.

## Operation identity

Handlers and requests use the same ID derived from the specialized declaration.
An explicit `@operation(id: "example.reader.read")` keeps that ID for a
non-generic operation. Specialization appends the trait's type arguments
followed by the method's type arguments, as in `example.reader.read<i32>`.
Hosts can grant each specialization independently.

Without an explicit operation ID, the compiler uses the effect ID (or the
qualified trait name), the operation name and the declared inputs in order.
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

The [host contract](../../packages/js-host/src/contract.ts) supplies `Context`,
`Closure`, `Place` and primitive types. The [package guide](../../packages/js-host/README.md)
describes public execution, DTOs, grants and isolation limits.

- Operation IDs select host handlers. The optional label suffix lookup
  rejects ambiguity. Clock grants supply ordinary standard time operations.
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
- A request scope starts a separate task group with explicit request grants
  and combines request and server cancellation signals. Input conversion,
  user code and output conversion all run inside that scope.
