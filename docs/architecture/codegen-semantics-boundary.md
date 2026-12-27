# The typed Wasm boundary

The [self-hosted compiler](../../packages/compiler/selfhost/README.md) and the TypeScript seed enforce the same separation between semantic decisions and Wasm emission. Both emit the [same host ABI](wasm-abi.md). Their in-memory representations of the checked program are specific to each implementation.

The [editor analyzer](../../packages/compiler/selfhost/src/analysis.voyd) loads source through a synchronous project reader and uses the same parser, linker and incremental checker. It exposes [source facts](../../packages/sdk/src/analysis/model.ts) without the Wasm emitter. The language server uses this API. The TypeScript implementation remains a reference for migration checks.

## Obligations of semantics

The checked program is the full language input to the backend. See `ProgramCodegenView` in [Voyd](../../packages/compiler/selfhost/src/program.voyd) and [TypeScript](../../packages/compiler/src/semantics/codegen-view/index.ts).

- Resolve names and visibility, check generic constraints, prove exhaustiveness, select overloads and prepare arguments in written order. Explicit defaults apply at the call site.
- Infer effect requirements through recursive calls and check them against exported signatures. Resolve trait dispatch, scoped handlers and continuations. Each operation carries a stable identity and signature.
- Represent mutable storage explicitly. Immutable reads, snapshots, temporary writes, field lenses, captures and lexical exits have distinct operations. A layout key used for reflection never changes storage identity.
- Emit concrete function bodies, typed parameters, slots, spans, results, effect requirements, dynamic target tables and test entries. Only symbolic validation uses abstract generic bodies.
- Provide the runtime type table, custom codec and key witnesses. References between functions and types are stable within the artifact.

## Self-hosted backend

[Semantic analysis](../../packages/compiler/selfhost/src/semantics.voyd) closes the work queue and selects concrete implementations. [Reachability](../../packages/compiler/selfhost/src/reachable.voyd) retains targets and computes per-entry operations. The [Voyd linker](../../packages/compiler/selfhost/src/linker.voyd) accepts the checked view, source locations, build settings and an independently assembled runtime. It plans Wasm sections, numeric function indices and callback tables.

With optimization enabled, [checked-view rewrites](../../packages/compiler/selfhost/src/optimize.voyd) specialize known witnesses and collection operations before following snapshot escapes across the call graph. The compiler then chooses calling conventions. [Aggregate analysis](../../packages/compiler/selfhost/src/aggregate_flow.voyd) can split a record into native lanes only if all producers and consumers agree. The original signatures remain available for reflection. [Storage planning](../../packages/compiler/selfhost/src/storage.voyd) chooses concrete layouts and fast field readers for boxed values.

[Instruction selection](../../packages/compiler/selfhost/src/emit.voyd) writes Wasm binary instructions directly. [Suspension analysis](../../packages/compiler/selfhost/src/suspension.voyd) chooses which functions need a [control-flow graph](../../packages/compiler/selfhost/src/segments.voyd) and a [resumer](../../packages/compiler/selfhost/src/resumable.voyd). Both paths call the same runtime operations. The [runtime linker](../../packages/compiler/selfhost/src/runtime_link.voyd) removes unused helpers and adjusts calls, exports, start and element indices. The final binary includes its own [source map](../../packages/compiler/selfhost/src/source_map.voyd) and [artifact metadata](../../packages/compiler/selfhost/src/artifact.voyd).

The guest returns a complete, executable module. For [release builds](../../packages/sdk/README.md#self-hosted-compiler), the SDK loads [Binaryen](../../packages/sdk/src/selfhost/post-link.ts) after linking and before compiling the returned module for the host. It preserves custom sections such as `voyd.2` and rebuilds the [source map](../../packages/sdk/src/selfhost/link-map.ts) at the new byte offsets. The CLI selects the level through the SDK. Bootstrap uses the guest's linked output so the same compiler can reproduce itself on Wasmtime.

## TypeScript seed backend

[Code generation](../../packages/compiler/src/codegen/index.ts) consumes the view and source locations. The [program planner](../../packages/compiler/src/codegen/plan.ts) assigns function tokens, names and signatures. The reachability walk and dispatch tables share the [same indirect references](../../packages/compiler/src/semantics/codegen-view/references.ts). A closure, constant, codec, field projection or key witness must never refer to a discarded body.

Binaryen assembles the module. The [linker](../../packages/compiler/src/codegen/wasm/link.ts) parses compiler-owned WasmGC helper definitions and passive data. User text enters data segments as escaped bytes. The emitter adds program bodies using Binaryen's typed expression API. Binaryen validates the linked module, removes unused helpers, validates again and optionally optimizes and revalidates. The [source map writer](../../packages/compiler/src/codegen/source-map.ts) emits the final binary from that module. The `voyd.2` custom section carries the [embedding contract](wasm-abi.md).

Only public application and test entries get Wasm exports. Internal symbols appear in debugging information. With source maps enabled, the optimizer preserves source functions so caller frames stay available when formatting a panic. Binaryen can still inline helpers. Tail calls deliberately release the caller.

The [calling convention analysis](../../packages/compiler/src/codegen/continuations/analysis.ts) propagates control transfers through direct calls, dynamic witnesses and possible closure targets. A closed effect row can still use a local handler. An ordinary function keeps its declared Wasm parameter and result types. Unaliased local places can become typed locals. An indirect edge inside a [recursive call group](../../packages/compiler/src/codegen/continuations/call-graph.ts) uses the continuation convention, even for a pure computation. This lets a trait or closure tail call release the boxed dispatch adapter. Constants and exclusive shared updates install synchronous guards so their callers stay direct.

## Optimized values

A [typed record reader](../../packages/compiler/src/codegen/wasm/records-typed.ts) casts once to the concrete WasmGC shape and checks its layout ID. Wasm can give two field orders the same physical type. A miss uses the ordinary named projection, including for records built by a host. Text spans, array and deque rings, and writable locations carry the common object header directly. The accessors, snapshot rules and public tags stay the same.

The [layout planner](../../packages/compiler/src/codegen/wasm/record-layouts.ts) allows direct tag comparisons only for closed unions of nominal objects with a single runtime spelling per variant. Consecutive tests of one saved local can share the tag. A shape alias, generic variant or custom representation keeps the general runtime check.

A [byte view](../../packages/compiler/src/codegen/byte-views.ts) can stay in three Wasm locals when one store defines it and every use reads its length or an indexed byte. Each store refreshes the backing array, offset and length, even inside a loop. Each indexed read evaluates the index once and checks the logical length at the original source site. An escaping value or a suspended function keeps the tagged reference.

[Release optimization](../../packages/lib/src/lib/binaryen-optimize.ts) uses Binaryen level 1 with shrinking disabled and a bounded inlining pass. The general and flexible inlining limits are 32, with 48 for a single caller. Both backends keep `ring.replace` out of line so array growth and snapshot detachment stay separate from common append operations. The SDK also keeps literal pool initialization in a shared helper and preserves checked calls that carry the only location of a potential failure. The optimizer restores process-wide settings even on failure. No source annotations or host configuration are required.

## Replacing continuation storage

The [backend interface](../../packages/compiler/src/codegen/continuations/backend.ts) has three responsibilities.

1. `prepare` receives the structured typed function, the control-transfer predicate and a callback that registers expressions before the linker freezes the module's tokens. It returns the emitter for this function. The program planner never reads a backend's private control-flow graph.
2. `helpers` supplies transfers, prompts, handler inheritance, synchronous guards, saved state and trap cleanup. No other runtime code reads the fields of an activation.
3. `finish` completes dynamic target tables after all functions have names and bodies. No table or frame field is exposed to a host.

The [shared storage helpers](../../packages/compiler/src/codegen/wasm/guarded-values.ts) own reference identity, locking and module constants. The backend provides [guarded calls](../../packages/compiler/src/codegen/continuations/guards.ts). Normal completion releases a lock or publishes a constant. Unwinding releases a lock or removes the pending initializer. A replacement backend can keep the same value layout and hooks.

The [outcome protocol](../../packages/compiler/src/codegen/wasm/outcomes.ts) owns request identity, validation of primitive replies, one-shot consumption, task results and accounting for paused frames. The backend hands `$makeRequest` an opaque `eqref` state. The protocol borrows it for `$pendingClauses` and `$forkState`, or consumes it once for `$resumeState` or `$cancelState`. A trap aborts the current call through `$abortActive`. Outstanding requests in the same instance stay valid.

The current [GC backend](../../packages/compiler/src/codegen/continuations/gc.ts) splits functions at control transfers. Each suspension saves a successor, the live local slots needed there and the current destination. A tail transfer needs no new destination. The return and handler chains are distinct. A resumed body's completion can return to a clause while operations still use the lexical handler chain. A request moves the active root out of the instance's current call. Consumption drops the request's references before continuing. Cancellation and exceptional cleanup use the same release rules for guards and saved callers.

A future typed-stack implementation can prepare the original structured body, hold an engine continuation reference and unwind information in a GC record and replace the associated transfer and cleanup helpers. Select that backend at the construction of `Program` in the emitter. Keep operation identities, argument order, the public outcome protocol, cancellation behavior and observation of live frames stable. A new target would need its own Binaryen feature configuration and engine validation. The current target requires no stack switching.

## Checking the contract

Use `node apps/cli/bin/vt.js inspect example.voyd --ir` for the view, `--abi` for the published contract and `--wat --opt` for optimized instructions. `npm run test:codegen` checks typed inputs, control flow, one-shot ownership and accessor signatures. [Conformance](../testing/conformance.md) verifies results through the SDK. [The native lane](../testing/README.md) drives the same ABI on Wasmtime.
