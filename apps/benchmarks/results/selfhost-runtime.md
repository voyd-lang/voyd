# Voyd runtime and compiler performance

The self-hosted SDK used **28.3% less time at `voyd` and 20.0% less at `release`** to rebuild the compiler. Both comparisons include producing an executable Wasm module. All six combinations of project and optimization level exceeded the target of 10% less median build time. The default unoptimized setting misses that target on repeated builds. Execution speed also varies by workload.

## Matched SDK builds

These [samples, hashes and counters](selfhost-runtime/results.json) were taken on 2026-12-26 on an Apple M5 Ultra with Node 26.15.1 and V8 14.6.202.34-node.59. The compiler revision was `73350577`. The dirty marker includes separate CLI and example work. Both SDKs received identical input files and paths. The TypeScript parse cache was disabled. Source loading from disk and SDK initialization were outside the timed interval.

The [runner](../../../scripts/selfhost/benchmark.mjs) rotates all four variants, discards four warmups and times eight builds per variant. Every build must reproduce its first Wasm hash. The guest uses the same unmodified stage 3 for both levels. At `voyd` the TypeScript seed still uses Binaryen for assembly, validation and unreachable module cleanup. The Voyd compiler links an existing runtime. At `release` both SDKs run Binaryen. The post-link pass lists differ because the Voyd linker has already removed unreachable helpers.

| Project | Level | TypeScript ms | Voyd ms | Time saved |
| --- | --- | ---: | ---: | ---: |
| Compiler | voyd | 1,014.53 | 727.46 | 28.3% |
| Compiler | release | 2,891.88 | 2,314.62 | 20.0% |
| Bytecode | voyd | 51.72 | 17.83 | 65.5% |
| Bytecode | release | 105.19 | 54.45 | 48.2% |
| Raytracer | voyd | 44.46 | 16.16 | 63.7% |
| Raytracer | release | 63.97 | 27.46 | 57.1% |

The slowest measured self-hosted build beat the fastest measured TypeScript build in each row. These repeated builds can benefit from engine caching. A fresh checkout that uses TypeScript to bootstrap the compiler also compiles the standalone runtime builder. Those one-time costs are outside the table.

## Default SDK behavior

Both installed SDKs use `none` when no optimization level is supplied. In [four fresh processes per combination](selfhost-runtime/default.json), alternating order, the first measurement includes importing the SDK, loading the compiler and compiling in-memory sources. It excludes Node startup. Each process then warmed up once more and recorded three builds on identical input. The tiny program simply returns 42. Every compiled compiler reproduced stage 3 and every tiny program returned 42.

| Project | TypeScript first | Voyd first | TypeScript warm | Voyd warm |
| --- | ---: | ---: | ---: | ---: |
| Compiler | 962.0 ms | 722.2 ms | 559.9 ms | 600.4 ms |
| Tiny program | 188.3 ms | 60.1 ms | 8.6 ms | 14.6 ms |

The default compiler rebuild took 24.9% less time on first use and 7.2% more on repeated builds. The TypeScript SDK retains syntax across builds. The self-hosted SDK starts a fresh Wasm instance each time.

A [separate cache control](selfhost-runtime/cache.json) rotated all three configurations in one process, discarded three warmups and measured six builds per mode on the compiler input. At `none`, TypeScript took 620.2 ms without its cache and 575.5 ms with it. Voyd took 599.2 ms. Disabling the seed's cache reversed the result but left only a 3.4% advantage. This remains a gap against the 10% goal.

## Execution and correctness

Each emitted compiler rebuilt the same 1,861,993-byte stage 3. The bytecode benchmark checked the independent result for 4,096 bindings. The renderer checked every RGB byte against a JavaScript implementation for two alternating frames. Execution medians in milliseconds use nine compiler samples and 36 samples per application. Instrumentation ran separately.

| Program | TypeScript voyd | Voyd voyd | TypeScript release | Voyd release |
| --- | ---: | ---: | ---: | ---: |
| Compiler | 648.855 | 644.049 | 559.654 | 538.027 |
| Bytecode | 1.027 | 1.023 | 0.946 | 0.959 |
| Raytracer | 8.420 | 8.056 | 8.273 | 8.085 |

The release bytecode median was 1.4% slower with the new compiler. Its code section grew from 20,263 to 21,096 bytes compared with TypeScript. Small differences from one session need repeated runs to establish a regression. All four compiler builds agreed on 59 peak live frames, 9,669 full table copies and 6,436,462 copied entries. All 80 observations in the independent storage suite matched between backends.

For each configuration, the seed and previous-stage bootstrap paths produced byte-identical runtime objects. Wasmtime also reproduced stage 3. Comparing the previous objects at `d96a14db` against the new objects found matching signatures for all 539 normal and 550 instrumented functions. The old measurement object also exported seven redundant private numeric aliases. The public host ABI is unchanged.

## Controls

A [separate run](selfhost-runtime/controls.json) suppressed the seed's last `remove-unused-module-elements` pass, asserted that no other optimization pass ran, and retained assembly and validation. The guest used ordinary `voyd` mode. A third variant kept the seed's normal cleanup and default memory parse cache. Three warmups preceded the six possible orderings. Each emitted compiler had to reproduce the guest output for that source tree.

| Identical compiler inputs | TypeScript with no passes | TypeScript with cache and cleanup | Voyd |
| --- | ---: | ---: | ---: |
| Current | 934.1 ms | 875.0 ms | 713.9 ms |
| Before the port, `d96a14db` | 878.1 ms | 835.3 ms | 657.4 ms |

## Phase profile

The [phase samples](selfhost-runtime/phases.json) use the same no-pass comparison in an independent run with three warmups and 12 samples. Timing probes were inserted at TypeScript phase boundaries and into a disposable copy of the guest using source-mapped call sites. Each SDK parsed the same 126 sources. Phase medians are independent, include probe costs and need not add to the uninstrumented totals.

| Phase | TypeScript ms | Voyd ms |
| --- | ---: | ---: |
| SDK and data transfer | 0.4 | 31.4 |
| Parse | 75.9 | 160.9 |
| Resolve modules | 42.2 | 85.1 |
| Semantics | 286.0 | 223.2 |
| Voyd optimizations | 21.3 | 73.4 |
| Code generation planning | 30.4 | 50.9 |
| Emit | 58.3 | 27.7 |
| Runtime assembly or linking | 245.8 | 15.4 |
| Separate Binaryen validation | 34.6 | — |
| Serialization | 84.9 | 11.8 |
| V8 module compilation | 1.2 | 1.4 |

Both SDKs produce a module through V8. The seed's independent Binaryen validation accounts for the separate row. The large savings in runtime assembly apply because applications reuse a preassembled runtime. The front end still spends more time parsing and resolving imports.

## CPU profiles and next steps

The initial profile after introducing generic schema definitions attributed about 52% of samples to effect verification, including callees. Checking each template repeated the fixed-point calculation for earlier bodies. The [solver](../../../packages/compiler/selfhost/src/effects.voyd) now tracks the callers of potential effect sources and reuses verified summaries for an unchanged prefix. Handler expansion, installations and dynamic dispatch retain full analysis. The [SDK](../../../packages/sdk/src/selfhost/post-link.ts) keeps frame protections, dead code removal, bounded inlining, local cleanup, source maps and validation.

The [Voyd-only profile](selfhost-runtime/voyd-profile.json) and [release profile](selfhost-runtime/release-profile.json) each sample four full SDK builds after three warmups at a requested interval of 150 microseconds. Inclusive percentages overlap.

- **Reuse parsed modules.** Parsing was 18.4% of Voyd-only samples, including 9.5% in the lexer. Keep immutable parsed declarations per SDK instance, keyed by module, path and source content. Preserve source discovery on each build, evict unreachable modules and test edits, deletes and concurrent builds. Resolution and semantic state must stay isolated.
- **Reduce snapshot and import costs.** `record.share` accounted for 9.8% of self samples, string equality for 9.5% and garbage collection for 9.3%. Import binding consumed 8.3% including callees. Check repeated table copies while binding overloads and updating existing entries. Use the storage counters to verify the effect of any change.
- **Measure post-link work separately.** The SDK post-link step accounted for 64.7% of release samples. Binaryen optimization itself accounted for 49.3%. Reading the module and restoring source locations accounted for 8.5%. Any further trimming of passes needs checks on the speed of emitted programs and on panic locations.

## Reproduce

From a built checkout with Node 26 and npm 11, run the following commands. The CPU profiler writes Chrome-compatible profiles and summary JSON under `apps/benchmarks/out/selfhost-parity/`. The phase and cache controls above were separate experiments.

```sh
npm run bench:selfhost
node --conditions=voyd-source --import tsx scripts/selfhost/profile.mjs
node --conditions=voyd-source --import tsx scripts/selfhost/profile.mjs --level release
```

See the [compiler guide](../../../packages/compiler/selfhost/README.md) for the seed-free rebuild and independent execution checks.
