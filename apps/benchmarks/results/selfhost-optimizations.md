# Self-hosting performance after seven compiler changes

**The same [Voyd program](../selfhost/compiler.voyd) runs 13.38× faster on V8, 11.03× faster on Wasmtime JIT and 11.11× faster on Wasmtime native AOT.** At 4,096 bindings, Voyd on V8 takes 1.26× as long as JavaScript and 3.45× as long as native Rust. The largest gain came from proving two reads of the symbol table safe.

The symbol table is still a local `Dict<String, Binding>`. The only `Ref` holds the two input strings between calls. The source, grammar, data structures and expected results are unchanged from the [original study](selfhost-performance.md). The starting compiler reproduced its optimized Wasm byte for byte. The comparisons below use a fresh measurement of that build.

## Runtime by change

Milliseconds per module from resident source through execution. Each row includes the preceding changes. Each Δ gives the percentage change from the previous row, calculated before rounding. Lower times are better. The shared references were **1.317 ms for [JavaScript](../selfhost/compiler.mjs)** and **0.482 ms for [Rust release](../selfhost/compiler.rs)**.

| Compiler | V8 | Δ | JIT | Δ | Native AOT | Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 22.264 |  | 92.845 |  | 93.051 |  |
| 1. Disjoint arguments | 22.170 | −0.4% | 92.480 | −0.4% | 92.657 | −0.4% |
| 2. Read-only expressions | 6.003 | −72.9% | 34.245 | −63.0% | 34.142 | −63.2% |
| 3. Escape analysis | 5.785 | −3.6% | 32.958 | −3.8% | 32.930 | −3.6% |
| 4. Fewer allocations | 2.705 | −53.2% | 16.029 | −51.4% | 15.831 | −51.9% |
| 5. Specialized collections | 1.942 | −28.2% | 11.469 | −28.4% | 11.398 | −28.0% |
| 6. Disable shrinking | 1.940 | −0.1% | 11.486 | +0.1% | 11.352 | −0.4% |
| 7. Inline small functions | 1.664 | −14.3% | 8.415 | −26.7% | 8.378 | −26.2% |
| **Net change** |  | **−92.5%** |  | **−90.9%** |  | **−91.0%** |

Step 1 alone is within run-to-run variation. V8 process medians were 22.10–22.44 ms for the original and 22.02–22.31 ms for step 1. The final build measured 1.66–1.68 ms. Both of the first two changes are necessary. The reduction appears on the row that completes the pair. Steps 6 and 7 were follow-ups to the profiles taken after step 5.

## Guest compilation through checked bytecode

To estimate the work of a compiler that never executes its own output, a second eight-round comparison stopped before the interpreter. It includes lexing, parsing, name resolution, type checking and bytecode emission. These are milliseconds for 4,096 bindings. JS took 1.237 ms and Rust took 0.450 ms.

| Compiler | V8 | JIT | Native AOT |
| --- | ---: | ---: | ---: |
| Original | 19.501 | 85.796 | 85.956 |
| 1. Disjoint arguments | 19.371 | 85.384 | 85.602 |
| 2. Read-only expressions | 4.486 | 29.476 | 29.307 |
| 3. Escape analysis | 4.257 | 28.301 | 28.196 |
| 4. Fewer allocations | 2.388 | 14.297 | 14.203 |
| 5. Specialized collections | 1.701 | 9.796 | 9.766 |
| 6. Disable shrinking | 1.705 | 9.822 | 9.794 |
| 7. Inline small functions | 1.456 | 7.103 | 7.107 |

The final compiler took 1.18× the JavaScript time on V8 and 5.74× on Wasmtime JIT. The independent endpoint run confirms the gain during compilation itself.

## Cost of building the Voyd program

Time columns use milliseconds. The SDK builds the benchmark itself. Each Δ is the change in milliseconds from the preceding row. The time the benchmark spends compiling a generated module is included in the runtime table above.

| Compiler | First SDK | Warm SDK | Warm Δ | Precompile | AOT Δ | Wasm bytes | Image bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 309.93 | 170.09 |  | 21.17 |  | 110,141 | 201,048 |
| 1. Disjoint arguments | 310.42 | 169.92 | −0.17 | 20.93 | −0.24 | 105,081 | 201,008 |
| 2. Read-only expressions | 309.61 | 170.06 | +0.14 | 20.95 | +0.02 | 104,273 | 200,976 |
| 3. Escape analysis | 309.44 | 170.16 | +0.10 | 20.97 | +0.01 | 101,507 | 200,912 |
| 4. Fewer allocations | 298.34 | 161.04 | −9.12 | 20.01 | −0.96 | 101,136 | 200,792 |
| 5. Specialized collections | 300.84 | 162.09 | +1.05 | 19.97 | −0.03 | 101,332 | 200,728 |
| 6. Disable shrinking | 284.27 | 150.77 | −11.32 | 19.98 | +0.003 | 101,390 | 200,728 |
| 7. Inline small functions | 295.82 | 159.34 | +8.57 | 27.43 | +7.46 | 102,894 | 246,488 |

Warm SDK compilation changed by **−10.75 ms (−6.3%)** overall. The first SDK build changed by −4.6%. Wasmtime compilation and serialization changed by **+6.27 ms (+29.6%)**. Wasm size changed by −6.6% and the serialized native module by +22.6%. These are net costs including downstream optimization. The image size excludes the linked Rust host.

Step 6 saved 11.32 ms per warm SDK build. Inlining then added 8.57 ms at the SDK and 7.46 ms at precompilation. In return it saves about 2.97 ms per warm Wasmtime invocation. Three warm calls recover the extra precompile time alone. About six cover both the SDK and precompile increases relative to step 6.

Wasmtime setup took 30.04 ms for JIT and 0.55 ms for the precompiled native image. The first full calls took 10.68 and 10.64 ms respectively. AOT primarily helps startup. V8 setup took 0.23 ms and the first call took 10.09 ms. V8 can defer compilation.

## Why the changes work

1. The [argument planner](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/semantics/arguments.ts) can distinguish `symbols` from `~code` in a call to `emit`. It compares storage paths, including ancestors and projections. A second call, `symbols.contains(decl.key)`, still marks the table shared. One unnecessary snapshot per insertion is enough to keep the quadratic cost.
2. The planner now checks the resolved expressions evaluated after each argument. Reading `decl.key`, `decl.root` or `inst.arg` from a stable receiver cannot change an earlier argument. A call inside the receiver can. After both proofs, no insertion detaches the symbol table. The locals array in the interpreter benefits from the same rule.
3. [Escape analysis](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/elide-snapshots.ts) follows immutable bindings and direct calls through recursion. A copy can disappear when its source stays stable and the callee only observes it. Stores, returns, captures and unknown users keep the snapshot.
4. The backend avoids traversing closed records with immutable fields, pools literal strings per instance, keeps i32 cells unboxed where possible, and skips temporary wrappers for common operations such as consuming a pop or converting a byte slice to text. The [storage rules](../../../docs/architecture/runtime-values.md#when-a-read-can-borrow-storage) describe the conservative paths.
5. [Collection lowering](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/specialize-collections.ts) probes a dictionary once when the optional is consumed directly. The backend specializes text keys, immutable appends, scalar pops and guarded variant reads. Shared arrays still detach on mutation. Escaping optionals keep their tags and mutable payloads retain value semantics.
6. The [Binaryen configuration](../../../packages/lib/src/lib/binaryen-optimize.ts) keeps optimization level two and changes the shrink level from one to zero. This reduces compilation work while barely changing the size of this module.
7. A final inlining pass with a size limit of eight folds small functions such as GC accessors into their callers. Two cleanup passes simplify temporary locals and remove unused work. This avoids repeatedly optimizing large callers. Source maps retain their protections for source frames, and the optimizer restores Binaryen's global settings even on failure.

The [storage tests](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/__tests__/storage.test.ts) exercise both safe borrows and required copies, including a write hidden inside a key expression. The [collection tests](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/__tests__/collections.test.ts) also cover shared, empty, boxed and escaping pops.

## What the profiles show

The storage counters and profiler measurements come from separate processes. Table bytes count allocations of dictionary and set backing columns. Copied entries include rehashes. Wasmtime collection counts and milliseconds are per module.

| Build | Full copies | Entries copied | Table bytes | V8 GC samples | JIT GCs | JIT GC ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 4,096 | 8,386,560 | 335,544,800 | 14.7% | 88.0 | 54.08 |
| 1. Disjoint arguments | 4,096 | 8,386,560 | 335,544,800 | 15.0% | 88.0 | 52.43 |
| 2. Read-only expressions | 0 | 6,138 | 327,520 | 16.9% | 16.0 | 12.21 |
| 3. Escape analysis | 0 | 6,138 | 327,520 | 17.3% | 16.0 | 12.34 |
| 4. Fewer allocations | 0 | 6,138 | 327,520 | 8.0% | 3.0 | 1.43 |
| 5. Specialized collections | 0 | 6,138 | 327,520 | 5.0% | 2.0 | 1.07 |
| 6. Disable shrinking | 0 | 6,138 | 327,520 | 5.0% | 2.0 | 1.05 |
| 7. Inline small functions | 0 | 6,138 | 327,520 | 5.7% | 2.0 | 1.08 |

The first change left all 4,096 detachments in place. The second eliminated them. Disabling just the disjoint-argument proof in a temporary copy of the step 2 compiler brought all 4,096 detachments back. Both proofs matter. Only ten growth events remain, copying 6,138 entries in total. In the V8 CPU profiles, `table.writable` fell from 53.8% to 1.9% of samples. The initial copying cost was quadratic in the number of declarations.

The [Wasmtime trace](../selfhost/gc.rs) covered 55.2% of JIT time before the changes and 11.9% afterwards. AOT went from 52.29 to 1.06 ms per module in the copying collector. The trace starts at root processing and excludes initial root discovery. These percentages refer to traced runs. Subtracting them directly from uninstrumented timings would mix measurements.

**The remaining gap is on Wasmtime.** The final JIT and AOT builds take 6.39× and 6.36× the time of JS, or roughly 17.4× the time of Rust on both paths. Collection time accounts for a small part of this difference. The final V8 profile attributes 25.7% of samples to lexing, 22.1% to bytecode emission and 14.4% to expression parsing. Inlined helpers contribute to their callers' samples.

Two additional Wasmtime JIT stack profiles found `lex` in 20.5–22.2% of samples and `emit` in 26.3–27.9%, counting the innermost source function under runtime helpers. Each ran for three seconds after 24 warmups with requested epoch intervals of 211 and 487 µs. Wasmtime samples at interrupt checks, which can overrepresent loops and function entries. The most frequent leaf in both profiles was the immutable-reference append helper (11.1–11.6% of samples). The next experiment for [V-512](https://linear.app/voyd-lang/issue/V-512/investigate-wasmtime-gc-and-allocation-costs-on-the-self-hosting) should separate the cost of building token and instruction records from the cost of appending them. Keep the current snapshot and boxed host paths as controls.

## Scaling and controls

A separate four-round run rebuilt the final module and verified the same Wasm hash. Full times are in milliseconds.

| Target | 1,024 | 2,048 | 4,096 | 4× input |
| --- | ---: | ---: | ---: | ---: |
| Rust | 0.123 | 0.244 | 0.481 | 3.90× |
| JavaScript | 0.342 | 0.683 | 1.318 | 3.85× |
| Voyd on V8 | 0.413 | 0.826 | 1.671 | 4.05× |
| Voyd on Wasmtime JIT | 1.994 | 3.702 | 8.435 | 4.23× |
| Voyd on Wasmtime AOT | 1.992 | 3.701 | 8.418 | 4.23× |

The next table uses the same 4,096-binding inputs and measures cumulative work from source through each named endpoint. Each endpoint runs separately. The checked-bytecode column is the closest comparison for a compiler that never executes its output.

| Target | Tokens | AST | Checked bytecode | Full run |
| --- | ---: | ---: | ---: | ---: |
| Rust | 0.098 | 0.167 | 0.450 | 0.481 |
| JavaScript | 0.330 | 0.513 | 1.254 | 1.318 |
| Voyd on V8 | 0.433 | 0.796 | 1.457 | 1.671 |
| Voyd on Wasmtime JIT | 2.335 | 3.592 | 7.111 | 8.435 |
| Voyd on Wasmtime AOT | 2.339 | 3.560 | 7.105 | 8.418 |

At 4,096 bindings, the two [source-level controls](../selfhost/build.mjs) changed elapsed time by at most 0.60% across the three hosts. One introduces a key local and explicitly passes `~symbols`. The other also names the locals-array index. The original syntax now performs similarly on this workload. All dictionary counter variants reported zero full copies at all sizes.

As a check outside the compiler workload, the [ray tracer](../voyd/ray.voyd) took 83.88 ms to compile with the original SDK and 83.68 ms with the final SDK. A 320×180 frame on V8 went from 8.356 to 8.330 ms. Eight rounds rotated the original and last three builds. Each process used five SDK warmups and ten measurements, then eight rendering warmups and twenty measurements. All RGB hashes matched the [two reference frames](../runner/ray.mjs). The frame clock excludes copying and hashing pixels.

## Verification

The [storage fixture](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/__tests__/storage.voyd) produced the same eleven expected results in debug and optimized mode at every stage and in the fields-only control. The read-only forwarding case went from one table copy to zero in step 3, while a retained closure still required one. Each JIT host contained the exact saved Wasm. Recompiling and serializing each module with the pinned Wasmtime configuration reproduced the bytes embedded in all eight native executables.

The build, workspace checks, full npm tests, codegen and performance suites, release native tests and portable Wasmtime checks passed. The final single-worker run executed all 17 workspace tasks without cached test results. The 277 default acceptance cases and three opt-in measurements passed in separate runs. Portable Wasmtime passed 266 cases in each of debug and optimized mode.

One parallel codegen run stopped with SIGILL in a Node worker. The immediate retry and ten subsequent parallel runs passed all 89 cases. The cause remains unconfirmed. Benchmark processes ran separately and all checksums matched.

## Reproduction

Run from the repository root with Node 26, npm 11, the workspace dependencies and the locked Rust dependencies. The [comparison instructions](../README.md#comparing-compiler-changes) describe how to capture each state using `node apps/benchmarks/selfhost/stages.mjs save NAME`. The first two commands need all eight snapshots. The last builds the current checkout directly.

```sh
node apps/benchmarks/selfhost/run.mjs --compare original,alias,fields,escape,allocation,collections,speed,inline --rounds 8 --profile --out apps/benchmarks/out/selfhost/optimizations
node apps/benchmarks/selfhost/run.mjs --compare original,alias,fields,escape,allocation,collections,speed,inline --rounds 8 --through compile
node apps/benchmarks/selfhost/run.mjs --profile --rounds 4 --out apps/benchmarks/out/selfhost/optimized-final
```

- The run used Apple M5 Ultra, arm64 Darwin 27.3.0, Node 26.15.1, V8 14.6.202.34-node.59, Rust 1.99.1 and Wasmtime 51.0.0 on December 24, 2026 Pacific time. All builds started from the local working tree based on `df500055` with pre-existing edits. The results identify source, inputs and optimized modules by SHA-256.
- The [driver](../selfhost/run.mjs) runs one target at a time. Each variant occupies each measurement position once and follows every other variant once. Target order reverses every round. JavaScript and Rust run once per round. Each fresh process checks all four endpoints for both inputs before 24 warmups and 32 recorded invocations on alternating inputs. Each warm runtime is the median of process medians. Each eight-round study verified 6,656 recorded invocations. The size and control sweep verified 5,376 more.
- Each timed module uses `optimize: true` with instrumentation off. V8 directly invokes a Wasm export. Both [Wasmtime paths](../selfhost/host.rs) use the production host, Cranelift and the default copying collector. The clock includes the call, fresh data structures and digest. Process launch, engine setup, input transfer and verification stay outside. V8 CPU samples and Wasmtime collection traces use separate processes.
- The [SDK timer](../selfhost/stages.mjs) starts after import and reading the source. Each of 64 fresh processes uses a single SDK with the parse cache disabled. Each build includes parsing, type checking, emission, Binaryen optimization, validation and `WebAssembly.compile`. The first build is reported separately. Five warmups including that build precede ten measurements. All 960 builds reproduced their saved bytes. The Wasmtime timer compiles and serializes the same bytes with the [image builder's settings](../../../native/crates/image/build.rs). It excludes Rust compilation, linking and I/O. Each process discards the first of seven samples.
- This is a valid, flat, single-module language with shallow expressions. It tests repeated compilation from resident source. Multi-file loading, diagnostics, generics, effects and generation of Voyd's own Wasm backend remain outside the workload.

The [eight-build results](selfhost-stages.json) include compiler timings, module hashes, storage counters and profiles. The [eight-build CSV](selfhost-stages.csv) records engine setup, first calls, warmups and individual runtime samples. The [checked-bytecode run](selfhost-compile.json) and [samples](selfhost-compile.csv) isolate the guest compiler. The separate [size and control results](selfhost-optimized.json) and [CSV](selfhost-optimized.csv) include the cumulative compiler phases. The [supplementary results](selfhost-validation.json) include storage checks, Wasmtime stack counts and the ray tracer samples.
