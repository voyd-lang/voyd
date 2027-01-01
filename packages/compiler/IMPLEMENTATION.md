# The Voyd compiler in Voyd

[compiler.voyd](src/compiler.voyd) is the entry point used by the CLI and the browser playground. It reads Voyd source and writes a complete WasmGC module, including the host ABI, reflection data and source map. The compiler itself is a Voyd program with the same ABI. It has no Wasm imports.

## Reproduce the compiler

Use Node 26 and npm 11 from the repository root. After `npm ci`, run

```sh
npm run bootstrap:selfhost
node apps/cli/bin/vt.js run example.voyd
```

The example returns `42`. The [bootstrap driver](../../scripts/selfhost/bootstrap.mjs) prints the size and SHA-256 of each stage and places the verified artifacts in `build/selfhost/`.

| Stage | Compiler used | Input | Output |
| --- | --- | --- | --- |
| 1 | [Pinned Voyd compiler](seed/current.json) with its own verified runtime | [Compiler](src/compiler.voyd) and [runtime builder](src/runtime/builder.voyd) | `stage1.wasm` and the two runtime objects produced by running the builder |
| 2 | `stage1.wasm` | Same sources and `runtime.wasm` | `stage2.wasm` |
| 3 | `stage2.wasm` | Same sources and `runtime.wasm` | `stage3.wasm` |

Every stage must be valid Wasm, expose `compile` and have no imports. Stages 2 and 3 must be byte-identical. Stage 3 must also recompile the runtime builder and reproduce both runtime objects byte-for-byte before the driver publishes the build. Stage 1 may differ when the current compiler changes how code is generated. The [driver](../../scripts/selfhost/driver.mjs) sorts the files and assigns paths under `/src` because file paths occur in the emitted source locations. Compiling from a physical checkout path produces different locations.

The [seed guide](seed/README.md) records the origin, hashes, update procedure and recovery steps. The cold path reads the checked-in seed, independently translates both projects and checks all bundled source files. The source host uses `tsx` to load its JavaScript tooling. The [import guard](../../scripts/testing/selfhost-only.mjs) rejects a dependency on the TypeScript Voyd compiler or Binaryen.

After `npm run build`, this rebuild uses plain Node, the SDK host and a previously built compiler. It does not load the TypeScript compiler, tsx or Binaryen.

```sh
node scripts/selfhost/bootstrap.mjs --from build/selfhost/stage3.wasm --out build/rebuilt
cmp build/selfhost/stage3.wasm build/rebuilt/stage3.wasm
cmp build/selfhost/analysis.wasm build/rebuilt/analysis.wasm
cmp build/selfhost/runtime.wasm build/rebuilt/runtime.wasm
cmp build/selfhost/runtime-instrumented.wasm build/rebuilt/runtime-instrumented.wasm
```

To perform the same check with a second engine and no JavaScript, run the [Wasmtime example](../../native/crates/runner/examples/selfhost.rs) with the [native prerequisites](../../native/README.md).

```sh
cargo run --locked --release --manifest-path native/Cargo.toml -p voyd-runner --example selfhost
```

For a closed rebuild this example starts Wasmtime's copying collector with a 256 MiB heap. Starting near the compiler's working size avoids repeated collections during heap growth. The compiler can release syntax and instruction trees before [final assembly](../../docs/architecture/codegen-semantics-boundary.md#from-checked-program-to-wasm). Pass `-- --heap-mib 0` to measure Wasmtime's default instead. Ordinary projects use the engine default unless you pass `--heap-mib`.

The same example can compile a project directly, with no JavaScript process. The installed Rust binary needs a compiler stage and its companion `runtime.wasm`. This builds and runs [example.voyd](../../example.voyd) using the default stage.

```sh
cargo run --locked --release --manifest-path native/Cargo.toml -p voyd-runner --example selfhost -- \
  --entry example.voyd --out build/example.wasm --opt
cargo run --locked --release --manifest-path native/Cargo.toml -p voyd-runner --bin voyd-native -- build/example.wasm
```

Use a new output path. Supply `--root` when the source root differs from the entry's directory. Repeat `--package NAME=PATH` to grant reads in specific package source directories. The example maps these directories to virtual paths, reads the modules requested by the compiler and rejects paths that escape a root. With `--entry packages/compiler/src/compiler.voyd --opt`, this mode also reproduces stage 3.

## Use a stage

The source CLI checks both the compiler sources and the runtime inputs against the last verified build. A cold or stale checkout rebuilds from the pinned seed. After editing std, web or auth, run `npm run bundle:sources` first. Use `npm run bootstrap:selfhost` to force a complete rebuild. An explicit `--from` requires the compiler, both runtime objects and `build.json` from one verified build.

The installed CLI uses the compiler packaged with the SDK. [Rebuilding from the npm package](../sdk/README.md#self-hosted-compiler) uses its separate `sources.json` input. This contains the compiler sources with the same virtual paths used by the bootstrap. The separate runtime builder lives in the repository. Installed compilers link the shipped runtime objects. To compare a particular stage with the pinned compiler, run

```sh
node apps/cli/bin/vt.js check example.voyd --compiler build/selfhost/stage3.wasm
node apps/cli/bin/vt.js check example.voyd --compiler packages/compiler/seed/v2/compiler.wasm
```

Use only trusted compiler and runtime files. Pass the compiler path with `runtime.wasm` beside it. Measured builds also need `runtime-instrumented.wasm`. The [SDK guide](../sdk/README.md#self-hosted-compiler) covers disk and in-memory compilation. Tools needing editor navigation can use the [SDK analysis API](../sdk/README.md#editor-analysis).

## Compiler boundary

Call the guest through the [Voyd host ABI](../../docs/architecture/wasm-abi.md).

| Entry | Inputs | Result |
| --- | --- | --- |
| `parse_cache_stats` | None | Module parses and hits, plus declarations reused inside edited modules by the last project load |
| `semantic_cache_stats` | None | Reused signatures and bodies, invalidations and emission counts from the latest session build |
| `parse_file` | One `SourceFile` with `file` and `source` | Parsed declarations and diagnostics |
| `compile` | A closed `Request` and runtime bytes | Success flag, Wasm bytes and diagnostics |
| `compile_project` | Request, runtime bytes and the all-tests flag | Compilation, public host contracts, declarations and sources |
| `compile_changes` | Same as `compile_project` | Project with declarations for changed files and a list of unchanged files whose declarations the caller already holds |
| `compile_edits` | Same as `compile_project` | Changes with the declaration counts to retain at both ends of each edited file |
| `compile_explained` | Same as `compile_project`, plus a flag selecting a closed workspace | Full project and the optional compiler cost report, collected after aggregate lowering |
| `compile_workspace` | Same as `compile_project`, plus a flag indicating whether the caller has the previous index | Same result as `compile_edits` for a closed source tree, with a full index when the flag is false |
| `compile_session` | Request, runtime bytes and [session options](src/compiler.voyd) | Project and index edits, optionally skipping code generation |
| `compile_indexed` | Same as `compile_session` | Session changes with an empty declaration list and a separate [packed index](src/declaration_index.voyd) for bulk transfer to the SDK |
| `compile_delta` | Same as `compile_session`, with the previous module held by the caller | Session changes, a `patched` flag and byte overwrites for a fixed layout |
| `inspect_session` | Same as `compile_session` | Inspection with the session's checked graph |
| `inspect_project` | Same as `compile_project` | Checked program, diagnostics and public contracts |
| `document_project` | Request, runtime bytes and a namespace string | Public [signatures and comments](src/documentation.voyd) by module, with diagnostics |

A [request](src/modules.voyd) contains `entry`, `root`, an array of source files, package roots as `{ name, root }`, `include_tests` and `optimize`. The project entries can request batches of missing files via [`voyd.compiler.sources.read`](src/loader.voyd). The SDK supplies a path-checked reader scoped to the configured roots. Parsing, type checking, code generation and the closed bootstrap require no host operation. User code receives its own grants only when run.

### Implementation templates

[Derivations](../../docs/architecture/decisions/derivations.md) are syntax templates. After importing names, the graph [expands](src/derivations.voyd) only the original applications and publishes ordinary implementations before checking contracts. The graph records the library scope for lexical references and the annotated declaration for ownership and substituted types. Both inspection entries return an `expansions` string from [the syntax renderer](src/expanded_syntax.voyd). The executable and program view use the normal checked functions.

Edits to template bodies and target shapes invalidate the bound graph. Projects mark their declaration index `derived` when applications are present. Request a full declaration index for the next edit in that case. The parser's prefix and suffix offsets cannot address the generated suffix.

### Incremental projects

The [loader](src/loader.voyd) retains [syntax and unresolved references](src/module_syntax.voyd) from one completed traversal per compiler instance. A hit requires the module name, package root, path and source text to match exactly. The host-backed path always probes the current source grant again. No reader or grant survives the request. A syntax failure leaves the last successful traversal intact. The next complete traversal evicts modules that are no longer reachable. The closed `compile` entry always starts from the supplied files.

For an edit, the [parser](src/parser.voyd) restarts the [lexer](src/lexer.voyd) at the last unchanged top-level head, including its documentation and UTF-16 position. It reuses earlier declarations. In a byte-identical suffix with unchanged UTF-16 offsets, the lexer can stop after two declarations of lookahead. The parser must reach a saved boundary with the same token, line and comments before it can reuse the remaining declarations. A missed boundary or lexical error triggers a full parse. Shifted spans are parsed again.

The loader also reuses the unresolved paths of each retained declaration. Keeping checkpoints from one original prefix and suffix bounds each edited file to two source buffers even when lexemes are slices. A separate single-document slot serves `parse_file`.

The [SDK](../sdk/src/selfhost-core.ts) transfers closed virtual projects in one call up to a budget of 4,194,304 UTF-16 units for paths and sources beyond the entry. The [workspace](src/workspace.voyd) can retain a bound graph when the entry, root, complete candidate path list, runtime library, references, prelude flags and declaration headers still agree. Adding even an unused file can change facade selection, so it forces fresh discovery. The resolver visits the same reachable files as the file reader. Disk access, packages, non-module paths and large virtual trees use batched candidate lookups. Each such call gets a new source grant.

Only a complete index from the immediately preceding successful compile or check can receive edits. The compiler supplies the counts of unchanged declarations at the start and end of each changed file. The SDK keeps those frozen entries, inserts the new middle and drops removed files. Several modules mapping to one file force a full index. Older compilers with `compile_changes` support reuse of whole modules. Parallel builds lease independent instances. Pass `compilerCache: "none"` to disable the session, or use `npm run bench:incremental` after building to compare fresh, unchanged and edited projects.

#### Semantic dependencies

Each compiler session owns one successful [checked snapshot](src/incremental.voyd). Its initial world contains the registered signatures before body checking. The entire binding environment guards lookups, including absent overloads, imports and implementations. A change to membership, signatures or declaration order rebuilds the binding snapshot. When an earlier edit only moves an ordinary primitive function without attributes or defaults, the checker can reuse its signature and refresh its positions.

After a binding change, only identical, lookup-free primitive functions can replay. The [revision comparison](src/revisions.voyd) matches free functions by qualified name and ordinal in the binder's original overload group. It verifies the physical source and span, comparing the full declaration when the file changed. Aliases, methods and generated specializations cannot stand in for a source declaration.

Within a compatible environment the [dependency graph](src/dependencies.voyd) starts from the changed declarations and follows reverse edges through specializations, direct callers, competing candidates, constants, closures and dispatch targets. The checker replays independent bodies in normal queue order, preserving the unvisited suffix after a diagnostic. It regenerates derived targets, validates generic templates and solves recursive effect summaries again. Missing imports are reported together once re-exports stabilize. The checker can still use the remaining bindings.

After a signature or body error, the checker probes independent declarations for additional diagnostics. Each trial starts with the validated types and registers the targets it visits on demand. The editor keeps locals, references and inferred return types from successful probes. It can recover these facts after a type declaration fails to resolve without reporting additional errors from those probes. Failed builds drop the semantic snapshot. The editor keeps its last successful snapshot and compares graphs again if the parser has advanced past it.

The [effect solver](src/effects.voyd) indexes callers of each target, including dispatch alternatives and closures. Each round revisits callers of changed summaries in the original order. The solve owns one mutable cell per new summary and publishes immutable values at convergence. A template probe can reuse the verified concrete prefix while dispatch, handler and request inputs stay fixed. New handler requirements or changed inputs force a full solve.

A [local edit](src/local_edits.voyd) can preserve the rest of the checked graph. The compiler checks the edited function and compares both syntax and typed instructions. A literal, operator or local read change must match an instruction at both its old and new span. With a fixed header the body can move internally. Only closed primitive functions can carry direct calls through this comparison or move with their header. A separate check admits a change of shape to an independent scalar expression. The editor requires unchanged positions or a replaceable frame. If a folded literal changes, the compiler updates each proven caller or returns to the dependency graph.

The snapshot retains original bodies that may participate in replay or a local edit. It [packs the other reachable bodies](src/checked_cache.voyd) in preorder, sharing strings and spans and recording child counts. The first build uses the original checked program. A later full link or inspection restores the packed bodies before exposing the view. A local relink reads only the directly editable functions. The editor already omits this program and pays no packing cost.

#### Executable reuse

The SDK can call `compile_delta` when it still owns a private copy of the last module from the same compiler instance, before post-link. When `patched` is true, the output byte array is empty. Apply each write at its absolute byte offset. No writes means the bytes are unchanged. Otherwise use the full compilation result. Callers always receive separate bytes. The SDK can share its private bytes with post-link, then copies them before the next write. An unchanged input can reuse the release result by identity. Otherwise post-link checks every byte before reusing its result. Checks, inspections and overlapping calls clear eligibility. Older compilers continue to send complete modules.

The [incremental linker](src/relink.voyd) retains one successful pre-Binaryen module with function offsets, source marks, site numbers, tokens and the runtime relocation table. For an isolated value edit it emits the old and new checked functions and verifies the old relocated bytes against the module. Call targets, site identities and the runtime relocation table must still agree. The linker can replace private scalar scratch locals, update source line starts and move the spans of signatures and sites.

If a source position, mark or body length changes, the linker checks the old marks against the image, adjusts body and code section lengths and updates the final source map. This includes the case where two instructions change width in opposite directions and leave the total length unchanged. With identical lengths and locations it replaces only the edited bytes. Any failed check triggers a complete link.

Compatible session checks and inspections can advance the checked program without emitting code. For each locally edited live function the image keeps the first displaced body until the next compile. That compile compares the original body with the latest one in function order. A failed check or build, a nonlocal change or incompatible settings discard the image. Cost reports use the full pipeline.

The SDK can reuse compiled instructions on a zero-write result. Release builds use a separate cache that checks the complete input to Binaryen. Both keep a weak reference to the corresponding module. The SDK clones it for each result and recompiles the bytes if the module is gone or the host cannot clone it.

See the [edit measurements](../../apps/benchmarks/results/semantic-edits/README.md) for the limits of these paths and check-only versus executable timings.

### Editor analysis

[analysis.voyd](src/analysis.voyd) is a separate entry point. Stages 2 and 3
must emit identical analyzer bytes. The bootstrap appends the verified
`voyd.library` section and records the result in `build.json`. The installed
analyzer takes only the source reader capability. Its program excludes Wasm
emission, linking and post-link optimization.

The [editor loader](src/editor_loader.voyd) replays source probes in traversal
order against the current reader. Before following a changed file's previous
dependencies, it checks the parsed paths, prelude and declaration headers.
Any mismatch restarts discovery. [Observations](src/observations.voyd)
record local scopes, inferred results, selected overloads and member candidates
during checking. Speculative candidates can contribute to completion, while
navigation uses committed choices. [The index](src/editor_index.voyd) resolves
token ranges, aliases and structural field origins. The editor can reuse
signatures across positional parameter renames in simple free functions.
Within the same binding environment, it also replays reads of primitive
fields on object parameters. A receiver query always revisits the requested
body. A checked body without calls can replace its observations in place
when its declaration name stays fixed and its local and reference counts
still match. Otherwise the checker rebuilds them in queue order.

[The SDK](../sdk/src/analysis/model.ts) exposes immutable source facts. It
retains unchanged library files and files of replayed positional functions
with stable imports. [Editor history](src/editor_reuse.voyd) compares the
checked observations of other files and revisits consumers of moved tokens.
Even after scanning a file, the guest can retain its reference list if all
the resolved targets, aliases and ranges still agree. A local edit can reuse
all body locations only when names and token ranges still agree. The guest
sends the changed interval of the inferred effect
rows after comparing the final names, written rows and locations. Both sides
base updates on the last successful check. A failed query returns current
diagnostics and available navigation facts without becoming the new base.

## Runtime assembly and linking

The [runtime builder](src/runtime/builder.voyd) is a second Voyd program. The [bootstrap host](../../scripts/selfhost/runtime.mjs) supplies the standard library and web sources, calls its `runtime` entry with measurement disabled and enabled, then validates both modules against the published host exports. The compiler and builder share the same byte encoders, [layout](src/runtime_schema.voyd) and [helper names](src/runtime_symbols.voyd).

- Define the runtime once using [Wasm instructions](src/runtime/instructions.voyd) and [module declarations](src/runtime/declarations.voyd). The [assembler](src/runtime/assembly.voyd) resolves names, interns signatures and strings, and writes WasmGC sections directly. Each object is an import-free Wasm module independent of the application.
- For a reflection change, edit the shared column order once. The [compiler](src/metadata.voyd) passes the row values by name. The [runtime](src/runtime/layout.voyd) passes the corresponding accessor names through the same functions.
- For a helper called from generated code, use the same symbol definition in the emitter and runtime. Private calls inside the runtime are resolved by the assembler. The linker uses exports from the resulting object and never compiles the builder during an application build.

The [object reader](src/binary.voyd) uses their private exports as a symbol table. After emission, the [runtime linker](src/runtime_link.voyd) follows calls from the application, start function and selected host exports. It drops unreachable helpers and unused trailing data segments. The [module writer](src/linker.voyd) installs direct functions and callback tables, relocates reflection data and publishes the ABI. An application using a synchronous adapter can require an external import. The compiler never calls an adapter.

The [relocation reader](src/relocations.voyd) reads the instruction subset emitted by the compiler and the runtime assembler. Keep it in sync when introducing new opcodes. The runtime reserves the function tables for the application. Its globals contain no function references. The linker renumbers functions in their original order and preserves the encoded width of call operands. This keeps the offsets within each function valid for source maps.

Runtime object format 4 stores the object kind and sharing state as unsigned bytes in WasmGC structs. An unsigned 16-bit layout index selects the record projection and update functions. The linker uses the general record representation for new layouts once the table fills. The linker repeats those exact storage types in every concrete record subtype. The type token and application fields retain their widths. The public `voyd.2` host ABI is unchanged.

Use the matching runtime objects when replacing a compiler. The SDK and bootstrap loader check exports before instantiating a compiler. Format 3 introduced `runtime_object_version` and format 4 added `runtime_layout_capacity`. Earlier compilers, including the pinned v3 seed, use format 2 objects. The seed first builds the new compiler and runtime assembler using its own objects. The resulting stage 1 can then link format 4.

The private `voyd.runtime` section starts with a format version byte followed by the NUL-separated string table. Index zero holds the empty string. `voyd.library` contains alternating module names and source texts, also separated by NUL. If a change affects the layout of the reflection image or the meaning of runtime symbols, update the format in [compiler-assets.ts](../lib/src/lib/compiler-assets.ts) and the [Voyd schema](src/runtime_schema.voyd) together. Both the SDK and the compiler reject incompatible versions even when the runtime was copied without its build manifest.

The optional `voyd.tokens` section records a length-prefixed list of string operand offsets per runtime function. The [linker](src/runtime_link.voyd) interns strings from reachable functions and rewrites those operands before scanning for calls, since the encoded integers can change width. Application literal offsets stay fixed. Older objects without that section retain all their strings. The runtime object remains executable in both cases.

## Follow a compilation

1. [Lexing](src/lexer.voyd) tracks UTF-16 offsets while scanning UTF-8. [Parsing](src/parser.voyd) handles layout, declarations, expressions and markup. [Module resolution](src/modules.voyd) loads the reachable graph.
2. [Declaration checks](src/contracts.voyd) validate the signatures and bounds used by [overload resolution](src/resolution.voyd) and [generic inference](src/inference.voyd). The [semantic pass](src/semantics.voyd) specializes function bodies, checks access and infers [effects](src/effects.voyd).
3. [Flow analysis](src/flow.voyd) tracks [variant tests](src/variants.voyd), writes in [loops](src/loops.voyd) and [handler access to storage](src/storage_requests.voyd). [Joins](src/joins.voyd) determine a common result type for branches and returns. [Reachability](src/reachable.voyd) computes requirements separately for each exported entry.
4. [ProgramCodegenView](src/program.voyd) carries the checked program across the backend boundary. [Optimization](src/optimize.voyd) and [suspension analysis](src/suspension.voyd) operate on that view. The [call graph](src/call_graph.voyd) identifies recursive calls through dynamic dispatch. The [emitter](src/emit.voyd) generates direct Wasm instructions. [Resumable functions](src/resumable.voyd) save live slots across suspension.
5. The linker writes [metadata](src/metadata.voyd), the [artifact](src/artifact.voyd) and [source maps](src/source_map.voyd). [Export planning](src/embedding.voyd) selects the required ABI helpers. Optimized builds plan [callback entries](src/callbacks.voyd) before emitting user functions so field reads also recognize records constructed only by the host adapter. Node, browser and native hosts use the same output.

The lexer, [syntax tree](src/tree.voyd) and checked program use [closed categories](src/kinds.voyd) for compiler decisions. Keep source spellings, runtime symbols and host operation IDs as data. The [parser result](src/syntax.voyd), [inspection view](src/view.voyd) and [diagnostics](src/diagnostics.voyd) convert these categories to stable SDK fields at the public boundary. A normal build skips the two recursive projections. [Control-flow segments](src/segments.voyd) use a payload for each exit so that only a suspension carries a saved resume target.

[Compiler IDs](src/ids.voyd) distinguish the module being searched from its resolved symbol, a declaration from its specializations, and a function from a local slot or a graph vertex. The first vertices of the suspension graph represent functions. Callback families occupy a separate range. The retention graph uses only synthetic vertices. Check absent indices before creating IDs. Keep sentinel values local to the table, stack or wire format that defines them.

[Type descriptors](src/types.voyd) live in first-use order. A `TypeId` addresses a slot in that array. Inserting the nominal descriptor before checking its fields reserves a slot for recursive references. Completing the fields, equality, hash or DTO representation updates the same slot. Look up existing arguments on the descriptor. Only open patterns, row markers and labeled record spellings still need the [type spelling parser](src/names.voyd). Aliases can share an underlying type or keep separate documentation for equivalent records. [Structural comparison](src/type_identity.voyd) still accounts for field order, labels, permissions and effect rows.

Each generic body check shares the concrete type table and adds a private suffix. Use `type_present` and `describe` for lookup and walk `type_count` slots through `type_at` so that the probe sees both parts. Its private types remain outside the concrete specialization index. A miss there still checks the canonical name. Only the concrete order reaches the checked program.

The linked graph interns nominal spellings by declaration. After binding imports, [method symbols](src/method_symbols.voyd) resolve each owner and trait pattern in the declaring scope. Large method and implementation groups index concrete nominal receivers. Lookup merges matching declarations with requirements, aliases, blanket and structural implementations in declaration order. Coherence still checks any pair whose heads might unify. Mismatch diagnostics use the complete method list.

A [specialization](src/specializations.voyd) uses its declaration, ordered argument types and any concrete receiver. The first handle selects a short chain. Check the declaration, arity and remaining handles before using a result. Additional entries and signatures registered before every handle is available use a dictionary keyed by declaration and ordered canonical type names. Check that dictionary on a miss even after recursive types have acquired handles.

All dense IDs are local to a checked graph, including speculative copies of its tables. Never put them in cached syntax or compare them across independent analyses. An edit that changes binding, a declaration, its dependencies or a type argument requires fresh resolution of the affected identities. Use qualified names, ordered type arguments and the published effect and operation IDs at persistent boundaries. Emit from the ordered descriptors and functions, never the lookup dictionaries. See the [cross-engine measurements](../../apps/benchmarks/results/identities/README.md).

[Source positions](src/source.voyd) use `ByteOffset` for UTF-8 slices and `Utf16Offset` for spans. A restart checks that the byte offset lies at a scalar boundary and maps to the cached position. A mismatch discards the restart. Public span fields remain UTF-16 integers. Generated columns in source maps use a separate byte offset into the Wasm module.

The [identifier tables](src/unicode_ranges.voyd) and [wire path character classes](src/runtime/unicode.voyd) are frozen data. Regenerate them with `node scripts/selfhost/unicode.mjs` when updating the language's Unicode version.

### Generic bodies and initializer checks

A generic body is checked in a copy of the concrete program. The [effect checker](src/effects.voyd) can skip a prefix of targets and types already known to have no effects when testing whether analysis is needed. If a probe introduces the first effect, the compiler normally solves the whole program. A single new function with a declared row can reuse empty summaries if no earlier function could contribute an effect. This requires a separate graph check and excludes callbacks, cleanup, handlers, dispatch and editor queries. A program with inferred summaries has a separate reuse check for changes to handlers and dispatch.

The [initializer check](src/constants.voyd) collects dependencies reachable from pending constants. Only roots on a cycle in the [call graph](src/call_graph.voyd) can fail. For indirect calls, follow concrete callback and witness values before reporting a cycle. Preserve declaration order for diagnostics. Keep the roots pending if new handlers, witnesses or type metadata could change the dependencies. A new check starts from the signature snapshot with its original roots.

## Optimize a program

The compiler's `optimize` flag enables the Voyd passes. These passes use the [checked view](src/program.voyd) to make decisions about representation, ownership, dispatch and control flow.

| Decision | Implementation |
| --- | --- |
| Replace a direct, argument-free call to a literal before pruning unused functions, preserving measured frames and indirect references | [Reachability](src/reachable.voyd) |
| Check a constant `i32` increment or decrement against its one possible overflow bound, and remove impossible division traps for known divisors | [Scalar emission](src/scalar.voyd) |
| Resolve known witnesses, fuse consumed lookups and pops, and lower cursors and ranges | [Witnesses](src/witnesses.voyd), [collections](src/collections.voyd) |
| Drop unnecessary snapshots across calls and promote unaliased places | [Escape graph](src/snapshots.voyd), [local rewrites](src/optimize.voyd) |
| Flatten private record flows through branches, loops, calls and multiple results | [Producers](src/aggregate_sources.voyd), [flow](src/aggregate_flow.voyd), [rewriting](src/aggregates.voyd) |
| Pass scalar fields directly through immediate host callbacks and their tail calls, while retaining the ordinary closure entry | [Scalar callback variants](src/callback_lanes.voyd), [adapter emission](src/callback_code.voyd) |
| Choose native field layouts, guarded projections, lens updates and closed union tags | [Storage](src/storage.voyd), [record code](src/record_code.voyd) |
| Keep unaliased arrays in locals, specialize packed reads and writes, and copy contiguous or wrapped storage on growth | [Collection operations](src/collection_ops.voyd), [packed arrays](src/runtime/packed.voyd), [ring storage](src/runtime/rings.voyd) |
| Cache byte views and emit checked operations and tail loops | [Byte views](src/byte_views.voyd), [emission](src/emit.voyd) |
| Join adjacent strings with one buffer extension for up to four operands | [Emission](src/emit.voyd), [text runtime](src/runtime/text.voyd) |
| Compare one to four literal UTF-8 bytes as a little-endian word after checking the span length. Reuse that word across consecutive `or` tests of the same local and byte width | [Text equality](src/text_equality.voyd), [key runtime](src/runtime/keys.voyd) |
| Compact the reflection image and defer scalar initialization | [Metadata](src/metadata.voyd), [linker](src/linker.voyd) |

Scalar callback specialization retains the general entry for callers using the ordinary ABI. The compiler shares tail callees across scalar variants and limits each attempt to 12 functions and 512 IR nodes. It discards the attempt if the input record escapes, the output cannot be projected safely or either limit is reached. Instrumented and suspending calls keep their original frames.

Direct assignments can use a native field store on an unshared record in a direct cell. The runtime checks ownership after evaluating the right-hand side. Closed records skipped by snapshot traversal, indirect lenses, shared records, other field orders and generic host values use the ordinary update path.

When an exported result might contain records, the [linker](src/linker.voyd) also exposes the runtime's existing `$recordField` accessor. For a matching record type with required fields the [JavaScript host](../js-host/src/runtime/bridge.ts) reads each field by token, avoiding temporary key and value vectors. Other records, custom conversions and older modules without this accessor still go through the graph reader.

The [SDK](../sdk/README.md#self-hosted-compiler) selects the final step. `--opt-level voyd` produces the guest's linked bytes. Bootstrap and the standalone Wasmtime compiler use this path. `--opt` and `--opt-level release` also run [Binaryen](../sdk/src/selfhost/post-link.ts) on those bytes in the host. The linker has already pruned the runtime. Binaryen inlines small helpers and eligible leaf functions, then simplifies locals and removes redundant instructions. Functions with mapped calls and checked failures retain their source frames. The guest can always rebuild itself without a host optimizer.

## Private array storage

[Array lowering](src/compact_arrays.voyd) uses [the aggregate flow graph](src/aggregate_flow.voyd) to connect producers, local copies, branches, loops, arguments and results. A closed single-field object with a required numeric field can use a packed array, including closed generic specializations. The array retains its type token. The checked view still controls construction, field visibility and reflection. Element writes project the field once. Reads reconstruct the nominal value wherever normal scalar replacement cannot remove it.

Private calls can also forward an immutable String field directly as one Wasm reference. The compiler's symbol and module IDs use this path. The [graph solver](src/call_graph.voyd) keeps a private `Array<VertexId>` for postorder and stores each edge as a pair of integer indices plus an indirect flag. Its family lookup takes an integer key and returns a vertex over two packed integer dictionary columns.

An unknown producer, a subtype, a mutable loan, a suspended or opaque call, a capture of the array or any unrecognized consumer keeps the connected array flow boxed. Host and codec entry points keep their public layouts. Dictionary keys and values, nested object fields and closure environments still use normal record layouts because these storage sites can escape to generic operations, custom equality or hashing, snapshots and reflection. Individual values read from packed arrays can cross those boundaries. See the [cross-engine comparison](../../apps/benchmarks/results/representations/README.md).

[Tag lowering](src/compact_tags.voyd) uses an i32 type token for a closed union of non-generic fieldless nominal variants. This handles matches, reordered members, widening, private calls, locals and eligible array flows. At a boxed use the runtime lazily caches one immutable zero-field record per variant. Custom equality and hashing still dispatch to the declared witness. Generic and reflected aliases keep canonical lookup. A union with payloads needs separate storage for the tag and live fields, including a distinct absent state for `Optional<i32>`. Those values retain their normal representation so every integer remains available.

## Verify a change

`npm run test:selfhost` builds the three stages and runs the existing conformance manifest, measured acceptance, SDK integration, browser worker examples and package tests. Integration includes local HTTP listeners. The [tooling regression](../../scripts/testing/selfhost.test.ts) also rebuilds in a new process with imports of the retired compiler and Binaryen blocked.

The [code generation fixtures](__tests__) run through the SDK in `npm test` and through the rebuilt stage in `npm run test:selfhost`. Use `npm run test:codegen` for a focused run. Source-based checks exercise ordinary, Voyd-optimized and release builds. For optimized language cases, the [test adapter](../../scripts/selfhost/conformance.ts) compares results, host interactions, failures and measured counters before and after Binaryen. `npm run bench:selfhost` checks the fixed point, bytecode workload and renderer against the seed. See the [current compiler and runtime profiles](../../apps/benchmarks/results/selfhost-runtime.md) and the [earlier cross-engine measurements](../../apps/benchmarks/results/selfhost-parity.md).

The [additional suites](../../docs/testing/README.md) have separate host prerequisites. To compile their fixtures with a particular stage, run

```sh
VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:perf
VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:portable
VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:native
VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:adapters
VOYD_BROWSER_TEST=1 npm run test:distributions
```

The distribution check installs the npm archives into a temporary consumer and rebuilds the compiler from the published sources without the retired compiler. With Chrome enabled it repeats the build in the browser and compares every byte.
