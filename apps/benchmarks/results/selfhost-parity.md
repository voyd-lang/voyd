# Self-hosted compiler optimization parity

On this machine, programs built in self-hosted release mode took **within 0.6% of the TypeScript seed's time** on all three in-process V8 workloads. The independent six-round bytecode comparison measured **1.2% more time on V8, 2.8% less on Wasmtime JIT and 3.4% less on Wasmtime AOT**. All measured storage and frame counters matched. These are measurements of specific workloads. The tests check results and counters without imposing a timing threshold.

Building the full compiler through the SDK cost **10.3% more** in self-hosted release mode. The [bootstrap](../../../packages/compiler/selfhost/README.md) uses the Voyd-only level, which took 962 ms to build the same compiler and requires no optimizer in the host. An application can choose [either level](../../../packages/sdk/README.md#self-hosted-compiler).

## What was compared

On 2026-12-26 we ran the [reproduction commands](../README.md#compiler-optimization-parity) on an Apple M5 Ultra, macOS arm64, Node 26.15.1, V8 14.6.202.34-node.59, Wasmtime 51.0.0 and rustc 1.99.1. The compiler and SDK were at `3db776f4`. The raw reports carry a dirty working tree marker because documentation, the HTTP harness and unrelated changes were present during the runs. They identify the measured binaries by SHA-256.

- **Seed** uses the TypeScript SDK with release optimizations. We separately compiled the same inputs with an archive of `drewy/voyd-rewrite` at `a98bbce1` and matched all five seed Wasm hashes in the linked reports, including both bytecode source paths.
- **Voyd** uses the stage 3 compiler with language-specific optimizations and the Voyd linker.
- **Release** uses the same stage and adds the SDK's post-link Binaryen passes. It preserves the `voyd.2` section and remaps source locations to the final instructions.

## Build and execution on Node

Times are medians in milliseconds. Build includes the SDK compilation through `WebAssembly.compile` with the compiler already loaded and the TypeScript parse cache disabled. Execution times measure the program each build produced. Module sizes include metadata and source maps. The code column counts only the Wasm code section. [Samples, hashes and counters](selfhost-parity/results.json) include the warmups.

| Program | Build mode | SDK build (ms) | Execution (ms) | Module (bytes) | Code (bytes) |
| --- | --- | ---: | ---: | ---: | ---: |
| Compiler | Seed | 2,981.61 | 742.507 | 6,318,636 | 968,196 |
| Compiler | Voyd | 961.96 | 906.264 | 1,818,947 | 483,476 |
| Compiler | Release | 3,288.57 | 739.932 | 2,325,324 | 1,025,448 |
| Bytecode | Seed | 109.55 | 0.969 | 89,105 | 20,263 |
| Bytecode | Voyd | 18.98 | 1.075 | 50,249 | 13,715 |
| Bytecode | Release | 80.52 | 0.967 | 52,889 | 20,553 |
| Renderer | Seed | 66.44 | 8.299 | 32,825 | 6,937 |
| Renderer | Voyd | 16.73 | 8.013 | 23,905 | 5,826 |
| Renderer | Release | 39.37 | 8.256 | 21,762 | 6,745 |

Binaryen reduced compiler execution time by 18.4% relative to Voyd alone. Inlining increased its code section by 541,972 bytes. It also added work to the build, while the renderer ran slightly faster with Voyd alone.

The [benchmark](../../../scripts/selfhost/benchmark.mjs) rotates order, excludes one initial build, times three builds per mode and checks deterministic output. Instrumentation runs separately.

| Workload | Warmups / samples per mode | Validation |
| --- | --- | --- |
| Compiler | 3 / 9 | Invoke `compile` in a fresh instance with the same virtual sources and runtime. Every result must match stage 3 byte-for-byte. |
| [Bytecode](../selfhost/compiler.voyd) | 36 / 36 | Compile and execute 4,096 bindings. Check token, syntax and bytecode counts and the independent [recurrence](../selfhost/corpus.mjs) for seed 17. |
| [Renderer](../voyd/ray.voyd) | 18 / 36 | Alternate two 320 × 180 frames. Check all 172,800 RGB bytes against the [JavaScript reference](../javascript/ray.mjs) outside each timed call. |

All three builds reproduced the same 1,818,947-byte stage 3, SHA-256 `4122ca5859b2cbe180d94a67ae9370ff5a0a1aecbc5609c4c883e9da0e43aaf0`. The measured rebuild peaked at 60 live frames, made 12,662 full table copies and copied 7,417,942 entries. Bytecode and rendering each peaked at seven frames and made zero full table copies. These [runtime counters](../../../docs/architecture/runtime-values.md#reproducing-the-measurements) exclude memory outside the instrumented operations.

## Bytecode across engines

The [engine runner](../selfhost/run.mjs) launches fresh processes, rotates compiler order, alternates inputs from seeds 73 and 197, and checks every result. The tables show medians of six process medians per combination. Each process warms up for 24 calls and measures 32. The first three columns include interpreting the emitted bytecode. The last three stop after emission.

| Build | V8 full | JIT full | AOT full | V8 compile | JIT compile | AOT compile |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Seed | 0.9276 | 2.4782 | 2.4765 | 0.7881 | 2.1596 | 2.1605 |
| Voyd | 1.0045 | 3.7700 | 3.7433 | 0.8404 | 3.2222 | 3.2042 |
| Release | 0.9391 | 2.4092 | 2.3922 | 0.8052 | 2.1163 | 2.0941 |

All times are milliseconds. The [full run](selfhost-parity/engines/results.json) and its [samples](selfhost-parity/engines/samples.csv) use the same three binaries as the [compile endpoint](selfhost-parity/through-compile/results.json) and its [samples](selfhost-parity/through-compile/samples.csv). This runner uses a physical source path and a separate process per build. Its source maps, module sizes and timings can differ from the in-process run above.

| Build | First SDK (ms) | Warm SDK (ms) | Wasmtime precompile (ms) | Wasm bytes |
| --- | ---: | ---: | ---: | ---: |
| Seed | 353.65 | 105.78 | 35.87 | 103,742 |
| Voyd | 66.00 | 19.28 | 23.77 | 54,922 |
| Release | 309.36 | 82.14 | 37.13 | 57,530 |

Each round rebuilds from the saved SDK and compares the emitted bytes against its snapshot. Warm SDK times exclude five warmups and include ten measured builds. Wasmtime precompilation excludes one warmup and includes six measurements. The runner loads the SDK entry and reads the input file outside the timed region.

## Typed HTTP callbacks

Each build produced two scalar callbacks, five prepared requests and two array writers. The [mixed workload](../README.md#effectful-and-json-requests) exercises typed arrays, JSON, file reads and a loopback upstream service. The [comparison](../selfhost/requests.mjs) rotated through every build order once in six rounds. It used four workers, eight connections, seed 73, compact JSON and no added delay. Each server warmed up on 24,000 requests and served five measured batches of 24,000.

| Host | Build | Requests/s | p95 (ms) | p99 (ms) |
| --- | --- | ---: | ---: | ---: |
| Node | Seed | 71,326 | 0.2050 | 0.3237 |
| Node | Voyd | 70,486 | 0.2064 | 0.3235 |
| Node | Release | 70,580 | 0.2076 | 0.3239 |
| Wasmtime AOT | Seed | 82,276 | 0.2044 | 0.3003 |
| Wasmtime AOT | Voyd | 83,989 | 0.1861 | 0.3059 |
| Wasmtime AOT | Release | 84,022 | 0.1882 | 0.3070 |

The table reports medians of six processes, pooling timed requests within each process. The [HTTP results](selfhost-parity/requests.json) include the individual batches. The independent client checked 4,320,000 timed responses and 5,185,512 responses including warmups and preflight checks. The server audit also checked memory, file and upstream lookups. This measures the complete service on loopback, including host and network overhead.

## Regression checks

At `d96a14db`, run `npm test` for the TypeScript seed and `npm run test:selfhost` for the self-hosted compiler. The [shared fixtures](https://github.com/voyd-lang/voyd/blob/d96a14db4b8c77d8b298d484985121e1940e42e2/packages/compiler/src/codegen/__tests__/fixture.ts) exercise source programs at each level. They check Wasm structure before inlining, observable behavior and counters. Tests that construct TypeScript IR directly still exercise the seed. The [conformance adapter](../../../scripts/selfhost/conformance.ts) replays optimized cases before and after Binaryen and compares normalized outcomes, host interactions and measurements.

The [storage tests](../../../tests/performance/README.md#storage-and-stack-depth) matched on all 80 counter rows for this build. To repeat the comparison after bootstrap, run

```sh
VOYD_STORAGE_REPORT="$PWD/build/selfhost/seed.json" npm run test:perf
VOYD_STORAGE_REPORT="$PWD/build/selfhost/guest.json" VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:perf
node -e 'require("node:assert/strict").deepEqual(require("./build/selfhost/seed.json").counts, require("./build/selfhost/guest.json").counts)'
```
