# Compiler and native HTTP measurements

These historical measurements include the four-row writer. The [controlled comparison](batching.md) explains why it was later removed.

This is the historical five-step experiment. The compact text change was removed. The [mixed HTTP follow-up](mixed-followup.md) measures the four retained changes and investigates the eight-connection slowdown.

Apple M5 Ultra, macOS arm64, Node v26.15.1, Wasmtime 51.0.0, rustc 1.99.1 (58cf8f9c3 2026-10-13) (Homebrew). All rows were measured on this machine from the same working tree on 2026-12-25. The baseline includes the earlier standard library and benchmark redesigns. Each row adds one change to the preceding build. Incremental deltas depend on that order.

## Compiler workload

For 4,096 bindings, elapsed time for the full pipeline fell 14.7% on V8, 32.9% on Wasmtime JIT and 33.2% on native AOT. Stopping after bytecode emission saved 16.6%, 36.1% and 36.4% respectively. A negative time change is faster. Reservation provided the largest improvement on both engines. Compact records helped V8 while adding about 1% on AOT. The text change showed no clear improvement beyond run-to-run variation.

### Lex, parse, resolve, check, emit and execute

| Cumulative change | V8 ms | Change | JIT ms | Change | AOT ms | Change |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 1.0850 |  | 3.6789 |  | 3.6910 |  |
| 1. Reservation | 0.9504 | -12.4% | 2.4622 | -33.1% | 2.4431 | -33.8% |
| 2. Compact records | 0.9309 | -2.1% | 2.4760 | +0.6% | 2.4674 | +1.0% |
| 3. Compact text spans | 0.9302 | -0.1% | 2.4740 | -0.1% | 2.4698 | +0.1% |
| 4–5. Final control | 0.9259 | -0.5% | 2.4700 | -0.2% | 2.4671 | -0.1% |

Same-run references for this pipeline were Java 0.7967 ms, JavaScript 1.3180 ms, Rust 0.4819 ms.

### Through bytecode emission

| Cumulative change | V8 ms | Change | JIT ms | Change | AOT ms | Change |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 0.9462 |  | 3.3726 |  | 3.3780 |  |
| 1. Reservation | 0.8129 | -14.1% | 2.1315 | -36.8% | 2.1212 | -37.2% |
| 2. Compact records | 0.7890 | -2.9% | 2.1576 | +1.2% | 2.1617 | +1.9% |
| 3. Compact text spans | 0.7935 | +0.6% | 2.1565 | -0.1% | 2.1570 | -0.2% |
| 4–5. Final control | 0.7891 | -0.6% | 2.1547 | -0.1% | 2.1480 | -0.4% |

Same-run references through emission were Java 0.6941 ms, JavaScript 1.2501 ms, Rust 0.4517 ms. These are separately timed endpoints. Subtracting medians is unreliable for estimating the cost of a single phase.

1. The lexer reserves one token per three source bytes as an estimate. The parser uses the token count as an upper bound for nodes. The emitter knows the exact instruction and binding counts. Every invocation still builds fresh collections. At 4,096 bindings the instrumented dictionary went from ten growths and 6,138 copied entries to zero of each. Cumulative table allocation fell from 327,520 to 163,840 bytes and peak table storage fell from 245,760 to 163,840 bytes. Both builds made zero full-table copies. These counters exclude arrays, object headers and GC. Overestimation can waste memory. In a separate 128-call Wasmtime trace, reservation reduced copying collections from 256 to 128. Time inside the traced collector section dropped from 139.2 to 9.5 ms. The trace excludes root discovery, and the result depends on heap size and collection timing.
2. Moving the payload reference off the common header removes a null reference from inline records, rings and text. An earlier prototype added subtypes for mutable records and text. It raised native runtime from 2.434 to 2.614 ms compared with reservation alone. The revised implementation uses a final payload type and keeps direct field reads. The archive retains the prototype measurements separately.
3. Source slices already carried a byte offset and length, and the optimizer fused the lexer’s conversion to String. No additional identifier string copy was available to remove. The revised text span folds tail ownership into the sharing flags and reuses the checked backing array for UTF-8 slicing. Each view saves one scalar field. It leaves the number of identifier objects unchanged.
4. Direct JSON decoding changes the native host alone. It has no SDK compilation step.
5. Batched writers apply to request callbacks with vectors. The final compiler guest is byte-identical to step 3. Its repeat timings are a control for noise.

The same two generated modules (seeds 73 and 197) alternate after both pass all four oracle checks. Each endpoint uses five rounds with rotating stage order. Each process runs 24 warmups and 32 measured calls. Tables show the median of the five process medians. The compiler here is a small typed expression compiler written in Voyd. Building that program is a separate workload below.

## Cost of optimized compilation

The SDK builds each saved source with its matching compiler. Optimization is enabled. The compiler cache and instrumentation are disabled. Timings include parsing, checking, code generation, Binaryen optimization and WebAssembly compilation. Source file reads and SDK import are outside the timer. All 15 builds in each process must match the saved Wasm exactly. The first SDK column is the median of five first calls. Warm is the median of five process medians after five warmups and ten samples each. The AOT build column measures Wasmtime compilation and serialization in a separate process, excluding Cargo and linking. Deltas are adjacent warm SDK times.

### Building the Voyd compiler benchmark

| Cumulative change | First SDK ms | Warm SDK ms | Δ ms | AOT build ms | Wasm bytes |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 229.69 | 107.53 |  | 35.55 | 100,424 |
| 1. Reservation | 231.92 | 108.93 | +1.40 | 36.35 | 103,832 |
| 2. Compact records | 231.89 | 108.77 | -0.16 | 35.99 | 103,742 |
| 3. Compact text spans | 232.52 | 108.69 | -0.09 | 35.99 | 103,719 |
| 5. Batched writes | 231.61 | 109.30 | +0.61 | 36.04 | 103,719 |

The overall warm SDK change was +1.76 ms (+1.6%). The last row measures recompilation of the identical guest.

### Building the Voyd HTTP application

| Cumulative change | First SDK ms | Warm SDK ms | Δ ms | AOT build ms | Wasm bytes |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 227.72 | 104.39 |  | 38.08 | 90,459 |
| 1. Reservation | 228.36 | 105.12 | +0.73 | 38.22 | 90,591 |
| 2. Compact records | 227.21 | 104.48 | -0.64 | 37.66 | 90,474 |
| 3. Compact text spans | 228.04 | 104.72 | +0.25 | 37.73 | 90,522 |
| 5. Batched writes | 228.42 | 105.16 | +0.43 | 38.11 | 90,731 |

The overall warm SDK change was +0.77 ms (+0.7%). Step 4 used the exact step 3 guest and toolchain, so the table omits a duplicate. Step 5 retains single-row compatibility exports. Its additional batch export changed the HTTP guest by +209 bytes. Small timing differences should be interpreted against the process-to-process spread in the raw data.

## Native server

The server runs a Wasmtime AOT image over real loopback HTTP/1.1 keep-alive. Each result comes from a fresh server and four local client workers, with correctness preflights, 24,000 warmups and five timed batches of 24,000 requests. Every status, receipt and customer lookup count is checked. CPU columns give server process microseconds per measured request, excluding the upstream and clients. Columns are separate medians across processes, so user and kernel medians need not sum to the total median.

### Cart with 12 lines and eight connections

| Cumulative change | req/s | Change | p95 ms | User µs | Kernel µs | Total µs |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 95,521 |  | 0.1352 | 6.552 | 3.829 | 10.450 |
| After 1–3 | 93,775 | -1.8% | 0.1443 | 6.568 | 4.053 | 10.648 |
| 4. Direct JSON | 111,398 | +18.8% | 0.1321 | 4.712 | 4.261 | 8.954 |
| 5. Batched writes | 114,635 | +2.9% | 0.1263 | 4.097 | 4.591 | 8.690 |

Direct decoding validates the entire document into typed lanes on supported body-only routes. Unexpected shapes, escaped keys and unsupported schemas use the existing parser. The handler runs at most once. Four-row writers turn twelve element calls into three. Short tails still use one call per remaining row. The price calculation, input data, receipt serialization and lookup policy did not change.

### Mixed workload with eight connections

| Cumulative change | req/s | Change | p95 ms | User µs | Kernel µs | Total µs |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 83,870 |  | 0.1922 | 5.613 | 6.738 | 12.366 |
| After 1–3 | 83,414 | -0.5% | 0.1955 | 5.607 | 6.825 | 12.435 |
| 4. Direct JSON | 81,910 | -1.8% | 0.2027 | 5.106 | 7.522 | 12.628 |
| 5. Batched writes | 79,468 | -3.0% | 0.2108 | 4.932 | 8.060 | 12.990 |

The mixed workload includes 40% POST requests, 25% upstream calls and 10% file reads. Checkout has both a cart body and an upstream call. At eight connections the final server spent less user CPU and more kernel CPU per request. The median number of involuntary switches per 120,000 timed requests rose from 13,457 to 14,489. The counters do not establish a cause. Throughput dropped 5.2% on the first shuffle and 0.6% on the second (seed 197). At 32 connections the measured throughput rose, so cart throughput alone is a poor predictor of service throughput.

### Endpoint and load checks

| Condition | Before req/s | After req/s | Change | p95 before ms | p95 after ms | CPU before µs | CPU after µs |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain JSON | 115,450 | 117,946 | +2.2% | 0.1214 | 0.1197 | 8.564 | 8.377 |
| Cart | 95,521 | 114,635 | +20.0% | 0.1352 | 0.1263 | 10.450 | 8.690 |
| Reordered cart | 94,679 | 111,948 | +18.2% | 0.1425 | 0.1307 | 10.546 | 8.904 |
| Checkout | 55,460 | 61,222 | +10.4% | 0.2384 | 0.2350 | 17.994 | 16.285 |
| Sync 8 | 114,628 | 115,079 | +0.4% | 0.1279 | 0.1259 | 8.697 | 8.645 |
| Sync 32 | 118,076 | 128,150 | +8.5% | 0.5189 | 0.4900 | 8.456 | 7.789 |
| Mixed 8 | 83,870 | 79,468 | -5.2% | 0.1922 | 0.2108 | 12.366 | 12.990 |
| Mixed 8, seed 197 | 81,157 | 80,704 | -0.6% | 0.2039 | 0.2099 | 12.780 | 12.821 |
| Mixed 32 | 89,866 | 92,498 | +2.9% | 0.6734 | 0.6920 | 11.574 | 11.263 |
| Delayed 8 | 11,490 | 11,507 | +0.1% | 2.7183 | 2.7293 | 39.108 | 37.328 |
| Delayed 32 | 44,031 | 43,860 | -0.4% | 2.9021 | 2.8997 | 14.671 | 14.549 |
| Paced 32 | 19,946 | 19,942 | 0.0% | 3.9036 | 3.9274 | 32.199 | 30.397 |

Eight connections and seed 73 are the defaults here. Sync substitutes in-memory work for file and network calls. Mixed uses the real file and local upstream. Delayed adds 2 ms per upstream call. Paced targets 20,000 requests/s with that delay and includes scheduling lag in latency. Tightly capped runs should be read by latency and CPU cost. The test has no TLS, database or separate load generator machine.

The main eight-connection runs use four rotating rounds. The second shuffle uses four paired rounds. The other conditions use two paired rounds in opposite order. Treat small changes as directional, especially with two rounds. The accompanying archive includes the process results and an exploratory five-build run. The exploratory run overlapped a build during the mixed case and is excluded from the reported medians.

## Raytracer control

The unchanged 320×180 renderer ran on V8 in before, after, after, before order. Each process verified 28 alternating frames against two pixel hashes. After eight warmups, the median frame time across processes went from 8.235 to 8.226 ms (-0.1%). Warm optimized SDK builds changed from 64.041 to 64.444 ms (+0.6%). This is a before/after control with two processes per build.


## Reproduction

Run from the repository root using Node 26, npm 11 and the benchmark toolchains. The server suite builds the native executable and covers synchronous, mixed, delayed and paced conditions. For additional endpoint runs select `cart,json,checkout` with the requests runner. Use distinct output locations to retain results across revisions.

```sh
node apps/benchmarks/selfhost/run.mjs --java --rounds 5
node apps/benchmarks/selfhost/run.mjs --through compile --java --rounds 5
npm run bench:server -- --targets native --seed 73 --rounds 2
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases cart,json,checkout --seed 73 --rounds 4
```

For a staged comparison, save the compiler before each edit with `node apps/benchmarks/selfhost/stages.mjs save NAME`. Run `node apps/benchmarks/selfhost/run.mjs --compare before,after --java --rounds 5` with the saved names. For the HTTP comparison, preserve each release executable and guest before rebuilding. Only the executable path changes between requests runs. Stage names in the measurements are 0 or base for the baseline, 1 for reservation, 2b for compact records, 3c for compact text, 4 for native decoding and 5 for the final build. The dirty revision identifies the starting checkout. Source and Wasm hashes distinguish the builds.

See the [measurement summary](compiler-and-http.json) for per-process build timings, stage hashes and median HTTP counters.
