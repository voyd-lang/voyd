# The typed Wasm boundary

The [Voyd compiler](../../packages/compiler/IMPLEMENTATION.md) makes
language decisions before emitting Wasm. JavaScript and Wasmtime consume
the [same host ABI](wasm-abi.md).

The [editor analyzer](../../packages/compiler/src/analysis.voyd) loads source through a synchronous project reader and uses the same parser, linker and incremental checker. It exposes [source facts](../../packages/sdk/src/analysis/model.ts) without the Wasm emitter. The language server uses this API.

## Obligations of semantics

The checked program is the full language input to the backend. See `ProgramCodegenView` in [program.voyd](../../packages/compiler/src/program.voyd).

- Resolve names and visibility, check generic constraints, prove exhaustiveness, select overloads and prepare arguments in written order. Explicit defaults apply at the call site.
- Infer effect requirements through recursive calls and check them against exported signatures. Resolve trait dispatch, scoped handlers and continuations. Each operation carries a stable identity and signature.
- Represent mutable storage explicitly. Immutable reads, snapshots, temporary writes, field lenses, captures and lexical exits have distinct operations. A layout key used for reflection never changes storage identity.
- Emit concrete function bodies, typed parameters, slots, spans, results, effect requirements, dynamic target tables and test entries. Only symbolic validation uses abstract generic bodies.
- Verify [initialization dependencies](../../packages/compiler/src/constants.voyd) after dispatch and key witnesses resolve. Building a closure can defer a constant read. Invoking it during initialization must follow the captured values and selected witness.
- Provide the runtime type table, custom codec and key witnesses. References between functions and types are stable within the artifact.

## From checked program to Wasm

[Semantic analysis](../../packages/compiler/src/semantics.voyd) closes the work queue and selects concrete implementations. [Reachability](../../packages/compiler/src/reachable.voyd) retains targets and computes per-entry operations. The [Voyd linker](../../packages/compiler/src/linker.voyd) accepts the checked view, source locations, build settings and an independently assembled runtime. It plans Wasm sections, numeric function indices and callback tables.

With optimization enabled, [checked-view rewrites](../../packages/compiler/src/optimize.voyd) specialize known witnesses and collection operations before following snapshot escapes across the call graph. The compiler then chooses calling conventions. [Aggregate analysis](../../packages/compiler/src/aggregate_flow.voyd) can split a record into native lanes only if all producers and consumers agree. The original signatures remain available for reflection. [Storage planning](../../packages/compiler/src/storage.voyd) chooses concrete layouts and fast field readers for boxed values.

[Instruction selection](../../packages/compiler/src/emit.voyd) writes Wasm binary instructions directly. [Suspension analysis](../../packages/compiler/src/suspension.voyd) chooses which functions need a [control-flow graph](../../packages/compiler/src/segments.voyd) and a [resumer](../../packages/compiler/src/resumable.voyd). Both paths call the same runtime operations. The [runtime linker](../../packages/compiler/src/runtime_link.voyd) removes unused helpers and adjusts calls, exports, start and element indices. The final binary includes its own [source map](../../packages/compiler/src/source_map.voyd) and [artifact metadata](../../packages/compiler/src/artifact.voyd).

The [compiler session](../../packages/compiler/src/compiler.voyd) gives
each large graph a separate lifetime. A one-shot build releases syntax
after verification, then releases unreachable bodies before optimization.
The linker's `plan` returns the optimized view. Only a cost report needs
the original view alongside it. A one-shot check stops after verification
and returns the same public interface and diagnostics.

Once the body and adapter code is ready, `generate` returns an `Assembly`
with encoded instructions, relocation inputs, source marks and function
headers. This lets the compiler release the checked and lowered trees
before `assemble` links the runtime and serializes the module. The SDK
session separately retains the [checked snapshot](../../packages/compiler/src/checked_cache.voyd)
needed for future edits. A successful incremental relink already has a
complete module and skips assembly.

The [syntax archive](../../packages/compiler/src/tree.voyd) and checked
snapshot keep the same compact [source positions](../../packages/compiler/src/source.voyd)
between SDK requests. Positions use UTF-16 offsets within each body.
Long spans, distant offsets and positions in another file keep the original
span. Expansion restores the full positions before inspection or emission.
One-shot builds share spans directly across the syntax and checked trees.

The guest returns a complete, executable module. For [release builds](../../packages/sdk/README.md#self-hosted-compiler), the SDK loads [Binaryen](../../packages/sdk/src/selfhost/post-link.ts) after linking and before compiling the returned module for the host. It preserves custom sections such as `voyd.2` and rebuilds the [source map](../../packages/sdk/src/selfhost/link-map.ts) at the new byte offsets. The CLI selects the level through the SDK. Bootstrap uses the guest's linked output so the same compiler can reproduce itself on Wasmtime.

## Optimized values

A [typed record reader](../../packages/compiler/src/storage.voyd)
checks the layout as well as the WasmGC shape. Two field orders may have
the same Wasm type. A miss uses named projection, including for values
constructed by a host. The [array planner](../../packages/compiler/src/compact_arrays.voyd)
can erase single-field wrappers or fieldless union tags only for a private,
closed representation. Escaping values retain their public shape.

A [byte view](../../packages/compiler/src/byte_views.voyd) can stay
in three Wasm locals when one store defines it and every use reads its length
or an indexed byte. Each store refreshes the backing array, offset and length,
even inside a loop. Each indexed read evaluates the index once and checks
the logical length at the original source site.

[Release optimization](../../packages/lib/src/lib/binaryen-optimize.ts)
uses bounded inlining, local simplification and cleanup on the linked module.
It restores Binaryen’s process-wide settings on exit. The [post-link pass](../../packages/sdk/src/selfhost/post-link.ts)
protects mapped functions and checked calls, and keeps selected helpers
out of line. Map entries refer to the final module. A source call can lose
its caller through tail transfer. Constant and local leaves can carry a
location even without a call.

## Continuation storage

A closed effect row may still have a local handler. Suspension analysis
propagates control transfers through direct calls, dynamic witnesses and
closure targets. Ordinary functions keep native Wasm signatures. An open
segment ends in one transfer. Operands evaluated before suspension move
to slots, leaving no live value on the Wasm operand stack.

- [Resumers](../../packages/compiler/src/resumable.voyd) receive a parent, program counter, environment and answer. The entry environment holds arguments. Subsequent environments save the destination’s live slots.
- [Frames](../../packages/compiler/src/runtime/frames.voyd) and [handlers](../../packages/compiler/src/runtime/handlers.voyd) keep return destinations separate from lexical handlers. A tail transfer needs no new destination.
- [References and lazy constants](../../packages/compiler/src/runtime/references.voyd) use guarded calls. Completion releases a lock or publishes a constant. Unwinding releases a lock or clears the pending initializer. [Cleanup](../../packages/compiler/src/runtime/finalizers.voyd) disarms each finalizer before running user code.
- A [host request](../../packages/compiler/src/runtime/requests.voyd) owns its suspended state until a single resume or cancellation. The host sees the [outcome protocol](wasm-abi.md), including operation identities and ordered arguments. It never inspects private frame layouts.

A different continuation representation would need to preserve request ownership,
unwinding, cancellation and frame accounting on both hosts. The current
backend requires no engine stack switching.

## Checking the contract

Use `node apps/cli/bin/vt.js inspect example.voyd --ir` for the view, `--abi` for the published contract and `--wat --opt` for optimized instructions. `npm run test:codegen` checks typed inputs, control flow, one-shot ownership and accessor signatures. [Conformance](../testing/conformance.md) verifies results through the SDK. [The native lane](../testing/README.md) drives the same ABI on Wasmtime.
