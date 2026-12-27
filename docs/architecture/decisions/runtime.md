# WasmGC and continuations

The compiler owns execution state. A host drives the [published ABI](../wasm-abi.md) without depending on the layout of closures, saved frames or writable storage.

## Lowering and emission

- Use a single typed lowering boundary and direct WasmGC emission. Keep ordinary calls on the native Wasm stack. Lower suspendable calls through a separate continuation backend.
- Type-check all user bodies before selecting reachable functions. Emit public entries, selected native tests, their dependencies and host-callable codec and key witnesses. Keep the complete metadata projection. Unaliased local cells use typed Wasm locals. Loans, projections and captured storage keep their identity.
- Each public alias of a callable entry exports the same Wasm wrapper. An explicit re-export of a concrete library function also receives a wrapper. Native test entries remain separate from source-level exports.
- Emit Wasm bytes from the [checked program](../codegen-semantics-boundary.md) and link the separately built [runtime](../../../packages/compiler/selfhost/src/runtime/builder.voyd). Keep source strings in data and metadata. The SDK uses Binaryen for release optimization and Wasm text inspection. Never retain views into Binaryen's Emscripten heap. A [separate stress probe](../../../tests/performance/scripts/binaryen-growth.mjs) forces growth across type building and module emission.
- Hide internal function IDs from Wasm exports and emit only the needed groups of embedding helpers. On builds with source maps, preserve user call frames with Binaryen’s `no-inline` pass scoped to source symbols. Helpers remain eligible for inlining. Saving and restoring the global pass argument keeps this choice local to compilation.

## Control transfers

- Analyze control transfers across direct calls and witnesses. A closed effect row can still contain a prompt. Preserve direct signatures on ordinary paths. Split suspendable bodies at control transfers and keep only live slots in GC frames. Tail transfers reuse the caller’s destination. Clear consumed request and prompt ownership to avoid retaining stacks on reference-counting engines.
- Keep the backend behind a compiler interface so a future implementation using typed Wasm continuations can replace activation capture, transfer, resumption and cleanup together. Keep the language, host operations and public outcome protocol independent of the activation representation.
- Propagate the remaining operations of a declared effect row through nested open handlers. A fixed specialization cannot cover every possible member of a generic family. Preserve callback provenance across task creation to keep the child's inherited handler requirements precise.
- Use the [shared outcome protocol](../../../packages/compiler/selfhost/src/runtime/requests.voyd) for request validation, lifetime and task results. A backend can wrap engine continuations in an opaque GC handle. The host, SDK, grants and wire protocol never decode state. A trap restores frame accounting to the total still held by outstanding requests.
- Keep synchronous callback and trait calls direct unless a candidate can transfer control or the dispatch crosses a recursive cycle. Group possible first-class callees conservatively. A conservative match can choose a resumable path for a pure higher-order call. It avoids an unbounded chain of native callers when the adapter would otherwise have to unbox each answer.
- Keep reference identity, locks and constant storage independent of how frames are saved. A failed initializer can retry after trap cleanup. Only its successful completion enters the cache. A synchronous local tail handler keeps the enclosing update lock. A request to the host or a resumable transfer during an exclusive update triggers the existing suspension guard.

## Embedding and portability

- Keep linear memory private by default. Hosts exchange opaque references and use the published accessors to copy data. This keeps object layouts out of the embedding contract.
- The public ABI uses runtime witnesses for trait objects. Both the selected receiver type and storage travel with the value, including for numeric primitives and values widened to a union. A separate metadata projection keeps alias order and documentation out of type identity.
- Version the custom section as `voyd.2`. Use integer tokens for interned names and opaque GC handles for values. Make a host wait an ordinary return, with a one-shot resume or cancellation. A synchronous external adapter can run inside an equality, hash or codec callback and uses the sole optional `voyd.external` import. All other platform operations use requests. No caller needs access to linear memory.
- Put values, text, shape reflection, equality, collections, MessagePack and typed data conversion in Wasm. Keep JS conversion at the actual embedding boundary. Remove the host MessagePack dependency. Check decimal conversion against round-trip and rounding cases.
- Verify the same modules on a standalone engine with stack switching disabled. The test runner compiles through the public SDK, then exits Node before executing guest code. A small Wasm driver holds opaque references on behalf of the native test harness.
- Keep public names available to SDK callers even when quoted identifiers collide with runtime exports. The metadata records a distinct wire name only for collisions. Check primitive answer tags before taking a request so a low-level caller can correct a type mismatch or cancel it.
