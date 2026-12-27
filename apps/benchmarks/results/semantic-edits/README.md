# Semantic reuse across edits

The session keeps a single checked snapshot and, after a successful executable build, one linked module. On the compiler edit the updated checker reused all 1,159 registered signatures and 1,469 bodies. It checked one body, generated its replacement and reused 1,241 other live functions. The measurements are end-to-end medians through the packaged SDK. The 20 ms target was exploratory.

## Why cache part of the linker

Before starting the emission work, a disposable, phase-instrumented compiler at V-529 (`b6b11624`) compiled its own unmodified source tree and the [comparison edit](../../../../scripts/selfhost/compiler-edit.mjs). Warm, optimized edits took 223.82 ms even with 139 syntax hits across 140 modules. Body checking took 102.16 ms. The following code generation costs alone were several times the target. The probes used the same [Wasm call-boundary technique](../../../../scripts/selfhost/phase-probes.mjs) as the regression suite, with separate probes for the body queue and lowering stages. Each row is a median, so the rows need not sum to the median build time.

| Phase | Milliseconds |
| --- | ---: |
| Local rewrites | 23.17 |
| Suspension analysis | 7.22 |
| Native layout selection | 22.59 |
| Storage planning | 3.44 |
| Emission and assembly | 16.44 |
| Runtime linking | 3.34 |
| Metadata image | 5.95 |
| ABI serialization | 4.84 |
| Source map | 3.47 |

The resulting [local edit check](../../../../packages/compiler/selfhost/src/local_edits.voyd) is deliberately narrow. It checks fresh IR and requires matching syntax positions, types and dependencies. The [linker](../../../../packages/compiler/selfhost/src/relink.voyd) verifies both the prior encoded body against the saved module and the new body's layout, helper calls, sites and locations. A different width, call graph or line table triggers a full link. Changes to the binding environment, including additions to previously empty candidate sets, invalidate the registered signatures. Invalid checks clear the semantic snapshot.

## SDK measurements

Run `npm run build` followed by `npm run bench:incremental` from the repository root. The [raw samples](incremental.json) include the source and compiler hashes, execution environment, first-use times, warmups, individual timings and reuse counters. These samples use Node 26.15.1 on an Apple M5 Ultra. The seed is the [verified v1 compiler](../../../../packages/compiler/selfhost/seed/README.md), which accepts the unsigned literals in the current sources. Every compiler uses its own matching runtime.

The [driver](../../../../scripts/selfhost/incremental.mjs) uses separate sessions for each mode and alternates two source versions. Each packaged compiler sample checks diagnostics and public analysis against the uncached SDK after stopping the timer. Executable samples verify the output digest for that producer, version and optimization level. The unedited, optimized compiler also reproduces the packaged module. The other projects execute both versions. Check-only calls return diagnostics, the source set and the declaration index. Full inspection also transfers the recursive instruction tree and is outside these timings.

The first four timings compare a clean session and a cached edit with Voyd optimizations. The last two are edit times for the v1 producer at the same optimization level and for the packaged compiler with Binaryen. All times are in milliseconds.

| Project | Check clean | Check edit | Executable clean | Executable edit | Seed edit | Release edit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Two files | 4.40 | 0.37 | 4.86 | 0.66 | 1.11 | 2.15 |
| Compiler | 193.07 | 2.57 | 295.48 | 7.97 | 246.42 | 1,547.58 |
| 501 files | 14.11 | 3.42 | 14.20 | 3.56 | 6.24 | 4.63 |
| 1,001 functions | 11.81 | 0.53 | 12.02 | 1.06 | 3.27 | 2.21 |
| Shifted spans | 11.79 | 6.19 | 11.96 | 6.33 | 5.69 | 7.46 |

The compiler edit reparsed one file and reused 145, including bundled libraries. With all optimizations disabled, a clean executable took 256.68 ms and an edit took 10.50 ms. In the shifted project one extra space moved all the following declarations. The checker reused 500 bodies and rechecked 501. The linker rebuilt the executable. This edit took longer than the seed. The 501-file test also invalidated the caller of the folded leaf literal.

A second experiment used 42 distinct, two-digit lower bounds from 11 through 52 in the lexer's digit check. These synthetic edits change the resulting compiler and are only for measuring rebuilds. Each version produced a unique hash, matched clean analysis and bytes, and after the first build re-emitted one function. With six warmups excluded, the check median was 2.52 ms (p95 3.05) and the optimized executable median was 8.50 ms (p95 9.35). The two sessions alternated order. Reference builds and explicit garbage collection every ten edits were outside the timed intervals. Across those four collections the process reported 170.7–171.8 MiB of used heap with both cached sessions and the clean reference loaded.

## Editor workloads

The [editor project](../../../../tests/performance/scripts/editor-project.mjs) generates one entry plus the specified leaf modules. Each benchmark runs five edits in a fresh process for each size. Values are medians in milliseconds. The [supplementary measurements](supplementary.json) include first checks and peak memory.

| Leaves × functions | SDK clean | SDK edit | Server clean | Server edit | Server hover |
| --- | ---: | ---: | ---: | ---: | ---: |
| 500 × 1 | 20.70 | 2.45 | 27.33 | 15.69 | 0.92 |
| 500 × 85 | 297.17 | 5.81 | 346.77 | 170.78 | 2.90 |
| 1,100 × 90 | 734.78 | 13.47 | 824.70 | 456.94 | 6.79 |

For the SDK, load the same files through two instances of `loadSelfHostedCompiler()`, one with `compilerCache: "none"`. Call `check` once on the cached instance. Then replace leaves 0 through 4 in order with `leaf(name, i + 1)` and run both checks per edit. Each result matched the clean one, including the updated documentation. Each cached edit parsed one module and checked one body. Reading the complete public declaration index still costs time at 99,001 functions.

The server numbers are a separate baseline from `npm run bench:editor --workspace @voyd-lang/performance-tests`, with `VOYD_LS_PERF_LEAF_COUNT`, `VOYD_LS_PERF_FUNCTIONS` and `VOYD_LS_PERF_EDIT_RUNS=5` set per row. The language server still used TypeScript for this run. It also builds navigation information. Its two larger cases exceeded the existing 1.5× speedup threshold.

Profiling the large editor case exposed repeated snapshots of the entire function queue on indexed reads inside cleanup scopes. On a 100 × 24 project, recording large ring reallocations in a disposable runtime showed 2,400 copies from the body checker before the [read optimization](../../../../packages/compiler/selfhost/src/snapshots.voyd) and zero after it. Only an immediate index with no intervening evaluation can bypass that snapshot. A computed index with a possible mutation still forces a copy.

## Validation and limits

The packaged compiler reproduced all 2,126,873 bytes on V8 and Wasmtime. In a separate comparison with V-529, 205 conformance inputs at two optimization levels produced identical diagnostics, public analysis, full inspection, cost reports, host operations, requirements and successful Wasm. An edit sweep compared 3,438 cases on virtual inputs and another 3,438 using source roots against clean builds. The [session tests](../../../../scripts/testing/selfhost.test.ts) cover shifted diagnostics, missing and restored files, successive grants, concurrent requests, changes to overloads, imports and witnesses, recursion, effects and generic specializations.

The unchanged [V-524 gate](../selfhost-regression/README.md) uses an older fixed input. It passed 30 of 32 checks over three rounds. The full build took 222.48 ms and the edit took 7.73 ms, down from 235.94 and 175.85 ms. Post-link took 1,365.67 ms. Closed compilation executed 8,751,764 WasmGC constructions and 5,354 whole-table copies, totaling 146,841 entries. The output was 1,724,354 bytes.

Both process memory checks **failed**. Peak resident memory reached 755,248 KiB before post-link and 949,088 KiB through post-link. The reference measured 525,856 and 731,744 KiB. [V-529](../identities/README.md) was already above the reference at 697,408 and 891,456 KiB. The benchmark includes two SDKs and the engine, plus Binaryen during post-link. A bounded cache can still hold a large graph and the last image. These measurements do not establish the retained size of either one.

A size-changing body, shifted declarations, changed type environment or edits that introduce a specialized target can still require the full pipeline. An editor that requests the complete checked tree also pays for its transfer. Keep check-only sessions separate from executable sessions to retain the last link. Release builds still run Binaryen after each edit.
