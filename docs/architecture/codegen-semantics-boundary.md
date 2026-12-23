# The typed Wasm boundary

The compiler has one source pipeline. [Analysis](../../packages/compiler/src/analysis.ts) reads source through a file resolver, loads trusted library sources from the generated bundle and links modules. The language server consumes this same analysis without loading Binaryen. The [pipeline](../../packages/compiler/src/pipeline.ts) only emits after a successful check.

## Obligations of semantics

[ProgramCodegenView](../../packages/compiler/src/semantics/codegen-view/index.ts) is the full input to the backend.

- Resolve names and visibility, check generic constraints, prove exhaustiveness, select overloads and prepare arguments in written order. Explicit defaults apply at the call site.
- Infer effect requirements through recursive calls and check them against exported signatures. Resolve trait dispatch, scoped handlers and continuations. Each operation carries a stable identity and signature.
- Represent mutable storage explicitly. Immutable reads, snapshots, temporary writes, field lenses, captures and lexical exits have distinct operations. A layout key used for reflection never changes storage identity.
- Emit concrete function bodies, typed parameters, slots, spans, results, effect requirements, dynamic target tables and test entries. Only symbolic validation uses abstract generic bodies.
- Provide the runtime type table, custom codec and key witnesses. References between functions and types are stable within the artifact.

## Obligations of the backend

[Code generation](../../packages/compiler/src/codegen/index.ts) reads the view, runtime ABI and diagnostic spans. Each scalar expression lowers to native Wasm operations or a specified host primitive. Direct calls pass the current invocation context. A tail call reuses the caller's stack position. The WasmGC argument pack crosses the host boundary, where the host handles storage, typed data, scheduling and granted capabilities. The host never receives source for execution.

Binaryen validates both the original module and optimized output. Source ranges survive in primitive call sites and the [source map](../../packages/compiler/src/codegen/source-map.ts). The emitted `voyd.1` section contains the information required to execute an already compiled module in a new process. See the [ABI](../rewrite/abi.md) for calling conventions, one-shot continuation ownership and data representations.

Use `node apps/cli/bin/vt.js --emit-ir-ast example.voyd` to examine the resolved view, `--emit-abi` for the published contract and `--emit-wasm-text --opt` for optimized instructions. `npm run test:codegen` builds test views directly. [Conformance](../testing/conformance.md) verifies results through the public SDK and real Wasm.
