# Generated code across engines and languages

[SDK build times and phases](../selfhost-incremental.md) · [Commands](reproduce.md) · [Bytecode](#bytecode-workload) · [Rendering and quotes](#shopping-service-and-rendering) · [Node controls](#node-transport-controls) · [Servers](#seven-http-conditions) · [Routes](#individual-http-routes) · [JSON](#json-field-order-and-spacing) · [Heap control](#wasmtime-heap-and-request-handlers) · [Longer runs](#longer-http-runs) · [Callbacks](#prepared-http-callbacks) · [Engine details](#engines-and-collectors) · [Adapters](#portable-adapters)

**TS and Voyd identify the compiler that built each Voyd program.** V8 and Wasmtime execute the resulting Wasm. JavaScript is an independent implementation on the same Node runtime. All Voyd entries in the overview use release optimization, including Binaryen.

## Overview

The first two columns are milliseconds per call or frame. Lower is faster. The remaining columns are HTTP requests per second. Higher is faster. Dashes mark combinations without a corresponding implementation. Each row represents a target available in that benchmark. These programs exercise different kinds of work, so there is no single overall ranking.

| Target · compiler | Bytecode ms | Frame ms | Shop/s | Mixed 8/s | Mixed 32/s | Sync 32/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 0.9266 | 8.200 | 110,506 | 69,777 | 72,619 | 112,025 |
| V8 · Voyd | 0.8627 | 5.175 | 117,824 | 71,626 | 73,098 | 109,483 |
| Wasmtime AOT · TS | 2.4677 | 17.000 | 120,025 | 82,180 | 93,119 | 124,495 |
| Wasmtime AOT · Voyd | 2.0613 | 7.576 | 124,455 | 83,725 | 94,019 | 127,801 |
| Wasmtime JIT · TS | 2.4845 | 17.013 | 120,251 | 81,993 | 92,103 | 127,300 |
| Wasmtime JIT · Voyd | 2.0661 | 7.569 | 125,244 | 81,535 | 92,625 | 130,735 |
| JavaScript | 1.3111 | 17.602 | 116,714 | 77,050 | 82,101 | 121,770 |
| Rust | 0.4763 | 4.778 | 125,024 | 68,090 | 82,153 | 146,962 |
| Swift | — | 6.782 | 106,748 | — | — | — |
| Java | 0.7248 | 7.240 | 77,993 | — | — | — |
| Go, 1 | — | 5.241 | 110,177 | 82,216 | 85,032 | 115,215 |
| Rust, poll | — | — | — | 67,592 | 80,606 | 148,240 |
| Go, 2 | — | — | — | 63,270 | 75,598 | 117,962 |
| Go, 4 | — | — | — | 61,564 | 84,835 | 107,828 |
| Go, 8 | — | — | — | 61,654 | 78,998 | 103,164 |
| Go, 16 | — | — | — | 56,653 | 51,536 | 86,798 |
| Go, default | — | — | — | 44,333 | 44,897 | 62,075 |

Bytecode covers the full 4,096-binding workload. Frame time covers a steady 320 × 180 render. The renderer comparison uses the engine harness for V8 and Wasmtime, with the copying collector on Wasmtime. Other languages use the application renderer. Shop covers the quote service. Mixed and Sync use the extended HTTP application, with the indicated connection counts and no added upstream delay. Go labels show GOMAXPROCS.

### Reading the results

- The self-hosted compiler generated faster programs in all 72 bytecode comparisons, saving a median 7.5% on V8, 19.9% on Wasmtime AOT and 20.5% on Wasmtime JIT. Those percentages give equal weight to each size, stage and optimization level within an engine. At release, Rust and Java finished the full 4,096-binding workload faster than the V8 builds. JavaScript fell between the V8 and Wasmtime builds.
- Both compiler builds rendered identical pixels. The Voyd build took 36.9% less time per frame on V8, 55.4% less on Wasmtime AOT and 55.5% less on Wasmtime JIT. Rust led the steady application comparison. Go and the self-hosted V8 release build were close.
- Executing a single quote directly in Wasmtime went from 784 to 195 ns. When the handler ran over HTTP, shopping throughput rose 6.6% on V8, 3.7% on Wasmtime AOT and 4.2% on Wasmtime JIT. The throughput change on mixed HTTP at 8 or 32 connections without added upstream delay ranged from -0.6% to +2.7%.
- In the [longer HTTP comparison](#longer-http-runs), all 12 throughput differences were under 2%. On V8 the SDK's shorter synchronous runs had suggested a 4.3% regression. Its [warmup data](#sensitivity-to-warmup) shows why a single run length can be misleading.
- The [memory lookup route](#wasmtime-heap-and-request-handlers) exposed a 38% throughput loss on the original native host. Reserving 256 KiB of total GC capacity for either build reduced the Voyd build's collection count from 36,000 to 140 per 24,000 requests.
- The numeric kernel improved on every engine. The local effect case was 1–3% slower under Wasmtime, and the cart kernel was about 3% slower with deferred reference counting. Read small differences cautiously, especially when only two processes were measured.
- The self-hosted release builds of the shop, raytracer and mixed service use 27%, 53% and 34% fewer Wasm bytes, respectively. The [size table](#artifact-sizes) separates program and package sizes.

### Environment and integrity

The machine was an Apple M5 Ultra on macOS 27.3. The run used Node 26.15.1, V8 14.6.202.34-node.59, Wasmtime 51.0.0, Rust 1.99.1, Swift 6.4.2, OpenJDK 21.0.13.1 and Go 1.27.5. The main comparisons used the compiler from `a08803db`. The renderer gained a JIT driver in `f24737dc`. The native comparison for shopping, HTTP, prepared callbacks and the longer runs used the handler reservation in `3003eaea`. The [heap experiment](#wasmtime-heap-and-request-handlers) also includes the earlier behavior. The [Node transport experiment](#node-transport-controls) and alternate JSON encodings ran at `308b2b1d`, which added both compilers to the Node controls. The [compiler report](../selfhost-incremental.md) describes the checkout and controls.

Each comparison uses a correctness check specific to that workload. The [host image audit](image-checks.csv) also checked 12 guest and host combinations across bytecode, shopping, mixed HTTP and callback builds. We checked the exact Wasm bytes embedded in the JIT binaries. For each AOT binary, we rebuilt the native image locally from its Wasm and verified that both the image and its metadata occurred in the executable. We did not execute external native images.

## Shopping service and rendering

The [shopping service](../../README.md#http-service) receives four quote requests for every product lookup. Four load-generator workers use eight persistent connections. Each process serves preflight requests, 24,000 warmups and five batches of 24,000 timed requests. The driver pools each process's batches and checks every response. p95 and p99 are per-process percentiles. Ready measures time from process launch until it accepts work.

The [raytracer](../../README.md#raytracer) alternates two camera positions at 320 × 180. Each rendered frame must match the reference RGB hash. The clock covers rendering through the finished buffer. It excludes engine setup, readback, image encoding and validation. The short protocol has ten warmups and twelve timed frames. Steady uses 60 and 60. The Wasmtime renderer has a separate driver, shown under [engine controls](#engines-and-collectors).

Each cell is the median of two processes, one per target order. Small differences between columns or adjacent rows may be noise. Throughput is higher-is-better. Lower times are faster. A dash marks an unavailable combination.

[Per-process summary](applications.csv) · [Batch timings, frame times, hashes and versions](applications.json)

| Language or engine · compiler | Requests/s | Range | p95 ms | p99 ms | Ready ms | Frame ms | Steady ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 110,506 | 108,824–112,188 | 0.155 | 0.180 | 368.7 | 8.249 | 8.203 |
| V8 · Voyd | 117,824 | 113,484–122,164 | 0.146 | 0.176 | 256.7 | 5.328 | 5.172 |
| Wasmtime AOT · TS | 120,025 | 119,459–120,592 | 0.115 | 0.125 | 54.1 | — | — |
| Wasmtime AOT · Voyd | 124,455 | 120,846–128,063 | 0.113 | 0.124 | 54.8 | — | — |
| Wasmtime JIT · TS | 120,251 | 119,773–120,729 | 0.114 | 0.125 | 133.7 | — | — |
| Wasmtime JIT · Voyd | 125,244 | 123,881–126,606 | 0.112 | 0.123 | 137.8 | — | — |
| JavaScript | 116,714 | 114,352–119,075 | 0.152 | 0.176 | 31.8 | 17.830 | 17.602 |
| Rust | 125,024 | 117,851–132,197 | 0.109 | 0.118 | 92.8 | 4.819 | 4.778 |
| Swift | 106,748 | 106,697–106,800 | 0.114 | 0.198 | 111.0 | 6.768 | 6.782 |
| Java | 77,993 | 77,598–78,389 | 0.153 | 0.241 | 41.9 | 12.568 | 7.240 |
| Go, 1 | 110,177 | 108,730–111,623 | 0.157 | 0.194 | 121.5 | 5.305 | 5.241 |

### Artifact sizes

The [size driver](../../README.md#output-sizes) verifies both builds of each program. Values are KiB before and after gzip. The package column includes the launcher where applicable. These are deployable artifacts under different runtime assumptions. A JavaScript module, a Wasm guest and a native executable have different dependencies.

[Exact counts, including launchers](sizes.csv)

| Target | Program | Default / gzip | Optimized / gzip | Optimized package / gzip |
| --- | --- | ---: | ---: | ---: |
| V8 · TS | server | 46.9 / 13.5 | 47.8 / 13.2 | 139.1 / 44.9 |
| V8 · TS | ray | 41.8 / 11.3 | 35.9 / 10.0 | 36.4 / 10.3 |
| V8 · TS | requests | 87.4 / 19.3 | 88.4 / 19.4 | 181.3 / 51.8 |
| V8 · Voyd | server | 33.5 / 11.2 | 35.0 / 10.8 | 126.3 / 42.5 |
| V8 · Voyd | ray | 24.6 / 9.0 | 16.9 / 7.0 | 17.5 / 7.3 |
| V8 · Voyd | requests | 53.4 / 14.9 | 58.1 / 14.9 | 151.1 / 47.2 |
| JavaScript | server | 2.1 / 1.0 | 1.1 / 0.7 | 13.2 / 4.7 |
| JavaScript | ray | 3.6 / 1.3 | 1.8 / 0.9 | 14.1 / 5.0 |
| JavaScript | requests | 4.4 / 1.7 | 2.2 / 1.2 | 15.8 / 5.9 |
| Rust | server | 2,703.2 / 946.0 | 1,179.2 / 514.8 | 1,179.2 / 514.8 |
| Rust | ray | 384.9 / 180.5 | 368.3 / 172.5 | 368.3 / 172.5 |
| Swift | server | 6,052.4 / 2,031.2 | 3,639.1 / 1,280.7 | 3,639.1 / 1,280.7 |
| Swift | ray | 72.8 / 15.0 | 53.8 / 10.7 | 53.8 / 10.7 |
| Java | server | 8.0 / 3.6 | 6.6 / 3.0 | 6.6 / 3.0 |
| Java | ray | 7.6 / 4.0 | 5.8 / 3.0 | 5.8 / 3.0 |
| Go, 1 | server | 7,507.0 / 2,881.5 | 6,121.0 / 2,593.0 | 6,121.0 / 2,593.0 |
| Go, 1 | ray | 1,616.7 / 658.3 | 1,550.7 / 688.2 | 1,550.7 / 688.2 |

### Native deployment sizes

The [image audit](image-checks.csv) also measures the complete native binaries used above. These include the Wasmtime host and the application. JIT embeds portable Wasm and includes the Wasmtime compiler. AOT embeds a precompiled image with metadata. The image column excludes the metadata. The bytecode executable includes its measurement driver. Compare within each workload as the host code differs.

| Program | Compiler · level | Wasm KiB | Image KiB | AOT MiB | JIT MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| Bytecode | TS · release | 101.3 | 254.2 | 2.94 | 9.76 |
| Bytecode | Voyd · release | 50.5 | 250.6 | 2.91 | 9.69 |
| Bytecode | TS · voyd | 99.9 | 221.4 | 2.91 | 9.76 |
| Bytecode | Voyd · voyd | 48.7 | 258.0 | 2.91 | 9.69 |
| Shopping | TS · release | 47.8 | 183.1 | 4.33 | 11.16 |
| Mixed service | TS · release | 88.4 | 271.1 | 4.44 | 11.19 |
| Shopping | Voyd · release | 35.0 | 198.4 | 4.34 | 11.14 |
| Mixed service | Voyd · release | 58.1 | 269.9 | 4.42 | 11.17 |

### Direct callback cost

Each release build of the shopping service ran in its own instance. For this control, a temporary extra export exposed the existing catalog initializer without changing the Wasm code section. Calls used the same captured catalog and varied the ID, shipping zone and membership flag. All returned fields contributed to a checked sum. The [timings](direct-callbacks.csv) measure 60,000 calls in a batch, with four warmup batches and twelve measured batches in alternating order. The medians include the host call and result consumption. They exclude HTTP, encoding and startup. Wasmtime used its copying collector and dynamic function API.

| Handler | V8 TS ns | V8 Voyd ns | Wasmtime TS ns | Wasmtime Voyd ns | TS allocations | Earlier Voyd | Voyd |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| lookup | 18.55 | 16.47 | 422.80 | 88.14 | 3 | 3 | 0 |
| quote | 75.07 | 59.90 | 784.36 | 195.36 | 5 | 5 | 0 |

[Allocation counts](direct-allocations.csv) come from a separate invocation with ID 37, zone 1 and membership enabled. They count executed WasmGC struct and array construction instructions after the catalog is ready. Engine and host allocations are outside the counter. The earlier Voyd build at `5881afb7` predates scalar callback specialization. The optimized path now forwards eligible fields as native Wasm arguments and results. A helper that computes additional fields still has to evaluate those expressions.

### Node transport controls

The [matched Node comparison](../../profile/matched.mjs) repeats the shopping workload for six processes per target, three per order. Each process has 24,000 warmups and 120,000 measured requests over eight connections. The first group compares the production SDK server with the [experimental adapter](../../profile/node.mjs). The adapter passes primitive arguments to exported pricing functions and reads the fields of the returned object. These calls follow a different path from the production callback entries. The independent JavaScript program provides a reference in each group.

The second group holds the adapter fixed and varies storage. The third also varies routing. Packed prices and stock use a single integer. Fast routes first try to match the benchmark's URL pattern directly. The numbers are medians across processes. [Per-process observations](transport.csv) include startup, latency and target order.

| Group | Target | Requests/s | p95 ms | p99 ms | Ready ms |
| --- | --- | ---: | ---: | ---: | ---: |
| parity | V8 · TS | 114,157 | 0.152 | 0.179 | 369.3 |
| parity | V8 · Voyd | 117,172 | 0.148 | 0.177 | 257.0 |
| parity | scalar · TS | 114,911 | 0.152 | 0.177 | 361.6 |
| parity | scalar · Voyd | 114,118 | 0.152 | 0.177 | 249.8 |
| parity | JavaScript | 119,163 | 0.151 | 0.175 | 30.7 |
| matched | JavaScript | 119,092 | 0.149 | 0.174 | 30.6 |
| matched | objects · JS | 120,257 | 0.149 | 0.174 | 30.8 |
| matched | scalar · TS | 115,402 | 0.151 | 0.178 | 364.1 |
| matched | scalar · Voyd | 115,578 | 0.151 | 0.177 | 249.3 |
| matched | scalar-packed · TS | 116,003 | 0.151 | 0.178 | 362.1 |
| matched | scalar-packed · Voyd | 116,617 | 0.151 | 0.178 | 249.9 |
| matched | integers · JS | 123,128 | 0.146 | 0.174 | 30.6 |
| routes | JavaScript | 120,280 | 0.150 | 0.174 | 29.9 |
| routes | objects · JS | 120,487 | 0.147 | 0.172 | 30.7 |
| routes | scalar · TS | 115,444 | 0.151 | 0.176 | 361.2 |
| routes | scalar · Voyd | 117,504 | 0.148 | 0.175 | 248.5 |
| routes | scalar-fast · TS | 117,498 | 0.148 | 0.176 | 362.6 |
| routes | scalar-fast · Voyd | 115,350 | 0.149 | 0.174 | 249.6 |
| routes | objects-fast · JS | 120,792 | 0.147 | 0.172 | 30.4 |
| routes | scalar-packed-fast · TS | 119,730 | 0.147 | 0.174 | 363.0 |
| routes | scalar-packed-fast · Voyd | 116,278 | 0.149 | 0.176 | 250.3 |
| routes | integers-fast · JS | 122,471 | 0.145 | 0.170 | 30.8 |

## Bytecode workload

The self-hosted compiler produced faster code in **72 of 72 comparisons**. We measured four cumulative endpoints at three input sizes, two optimization levels and three engine modes. In 72 comparisons the slowest self-hosted process median was faster than the fastest seed-built process median. Time savings ranged from 4.7% to 32.2%, and 52 medians saved at least 10%. The count describes coverage because the endpoints overlap.

The [program](../../selfhost/compiler.voyd) tokenizes generated sources, parses expressions, emits bytecode and runs it. Rust, Java and JavaScript implement the same workload. The two inputs at each size alternate during timing. Each of four rounds uses a new process per build, engine and size. After preflight there are 512 warmups and 512 timed calls. The tables show the median of the four process medians in milliseconds. Lower is faster.

[Summary at all sizes](bytecode.csv) · [Process samples and setup times](bytecode-processes.csv) · [Build timings, hashes and profiles](bytecode-builds.json)

### End to end at release

| Bindings | V8 TS / Voyd | Wasmtime AOT TS / Voyd | Wasmtime JIT TS / Voyd | Rust | Java | JavaScript |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,024 | 0.2285 / 0.2105 | 0.7879 / 0.6848 | 0.7836 / 0.6837 | 0.1217 | 0.2706 | 0.3114 |
| 2,048 | 0.4628 / 0.4273 | 1.3085 / 1.0952 | 1.3098 / 1.1061 | 0.2408 | 0.3933 | 0.6281 |
| 4,096 | 0.9266 / 0.8627 | 2.4677 / 2.0613 | 2.4845 / 2.0661 | 0.4763 | 0.7248 | 1.3111 |

### Building the bytecode program

Each of four SDK sessions per build compiled the same source 15 times with caching disabled. The first column of timings records the first call after loading the SDK. The warm measurement uses the last ten calls. Each build had to match the saved Wasm bytes. These snapshots use the program's checkout path. The [SDK comparison](../selfhost-incremental.md#building-through-the-sdk) uses a short virtual path. Paths occur in serialized source locations, so the byte sizes differ between experiments.

Wasmtime AOT translation and serialization run separately, with six measurements after one warmup. No engine translation time is included in the per-call execution numbers above.

| Build | Wasm B | First build ms | Warm build ms | Precompile ms | V8 setup ms | AOT setup ms | JIT setup ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| TS, release | 103,742 | 352.81 | 105.43 | 36.04 | 0.228 | 0.539 | 38.587 |
| Voyd, release | 51,704 | 219.07 | 40.54 | 36.25 | 0.226 | 0.465 | 39.054 |
| TS, voyd | 102,300 | 256.60 | 49.68 | 21.58 | 0.232 | 0.571 | 23.667 |
| Voyd, voyd | 49,898 | 38.24 | 9.03 | 24.45 | 0.273 | 0.623 | 26.663 |

### Release at 4,096 bindings

| Through stage | V8 TS / Voyd | AOT TS / Voyd | JIT TS / Voyd | Rust | Java | JavaScript |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| lex | 0.2602 / 0.2449 | 0.7865 / 0.5730 | 0.7919 / 0.5732 | 0.0988 | 0.4620 | 0.3038 |
| parse | 0.4693 / 0.4380 | 1.5535 / 1.2323 | 1.5513 / 1.2397 | 0.1665 | 0.4988 | 0.4970 |
| compile | 0.7879 / 0.7506 | 2.1499 / 1.8015 | 2.1559 / 1.8031 | 0.4497 | 0.7330 | 1.2287 |
| full | 0.9266 / 0.8627 | 2.4677 / 2.0613 | 2.4845 / 2.0661 | 0.4763 | 0.7248 | 1.3111 |

### Language optimization only at 4,096 bindings

| Through stage | V8 TS / Voyd | AOT TS / Voyd | JIT TS / Voyd | Rust | Java | JavaScript |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| lex | 0.2645 / 0.2424 | 1.2374 / 0.8501 | 1.2397 / 0.8408 | 0.0988 | 0.4620 | 0.3038 |
| parse | 0.4934 / 0.4360 | 2.4698 / 1.8472 | 2.4905 / 1.8683 | 0.1665 | 0.4988 | 0.4970 |
| compile | 0.8389 / 0.7784 | 3.4851 / 2.7921 | 3.5157 / 2.7824 | 0.4497 | 0.7330 | 1.2287 |
| full | 1.0039 / 0.9069 | 4.0160 / 3.1839 | 4.0614 / 3.1756 | 0.4763 | 0.7248 | 1.3111 |

The endpoints are cumulative. Each row comes from a separate run. Subtracting their medians does not reliably isolate one phase. The Rust, Java and JavaScript columns repeat the same controls for both optimization levels.

The profiles use separate V8 and Wasmtime runs of the full 4,096-binding case. In the release build from Voyd, lexing and emission accounted for 24.0% and 21.6% of V8 CPU hits. Garbage collection accounted for 15.8%. The traced Wasmtime AOT collectors recorded 512 / 512 collections in 512 calls after warmup. They spent 37.6 / 37.8 ms between root processing and end events. Tracing and sampling were off for the main timings.

## Seven HTTP conditions

The [server suite](../../README.md#server-comparison) exercises an extended service with memory, file, JSON, cart and upstream HTTP work. Sync replaces asynchronous lookups with in-memory operations. Mixed uses the local upstream without delay. Delay adds a two-millisecond upstream timer. Each ran at eight and 32 connections. The final column schedules the delayed mix at 20,000 requests/s over 32 connections. **Paced measures latency at an offered load.** Its throughput is capped by design and its latency includes queueing.

One build per target, two fresh processes in opposite orders for each condition, seed 73, four client workers, compact JSON and HTTP/1.1 keep-alive. Each process gets 24,000 warmups and five timed batches of 24,000 after preflight. The suite validated 30,247,740 responses including 25,200,000 timed ones. Go labels give GOMAXPROCS. These are local whole-stack measurements. Clients, upstream and server share the machine.

[Configuration](server.json) · [Per-process measurements and resources](native-http.csv) · [Batches](native-batches.csv) · [Per-route latencies](native-routes.csv)

### Requests per second

| Target | Sync 8 | Mixed 8 | Delay 8 | Sync 32 | Mixed 32 | Delay 32 | Paced 32 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 103,654 | 69,777 | 11,046 | 112,025 | 72,619 | 42,753 | 19,945 |
| V8 · Voyd | 104,405 | 71,626 | 11,081 | 109,483 | 73,098 | 42,690 | 19,941 |
| Wasmtime AOT · TS | 116,140 | 82,180 | 11,526 | 124,495 | 93,119 | 43,834 | 19,942 |
| Wasmtime AOT · Voyd | 115,240 | 83,725 | 11,532 | 127,801 | 94,019 | 43,941 | 19,942 |
| Wasmtime JIT · TS | 119,481 | 81,993 | 11,492 | 127,300 | 92,103 | 43,877 | 19,948 |
| Wasmtime JIT · Voyd | 117,058 | 81,535 | 11,493 | 130,735 | 92,625 | 43,713 | 19,949 |
| JavaScript | 110,983 | 77,050 | 11,231 | 121,770 | 82,101 | 43,546 | 19,943 |
| Rust | 131,281 | 68,090 | 11,932 | 146,962 | 82,153 | 43,919 | 19,950 |
| Rust, poll | 125,473 | 67,592 | 11,892 | 148,240 | 80,606 | 44,265 | 19,945 |
| Go, 1 | 108,509 | 82,216 | 11,361 | 115,215 | 85,032 | 44,243 | 19,942 |
| Go, 2 | 82,442 | 63,270 | 11,689 | 117,962 | 75,598 | 44,685 | 19,950 |
| Go, 4 | 79,270 | 61,564 | 11,640 | 107,828 | 84,835 | 44,367 | 19,943 |
| Go, 8 | 79,527 | 61,654 | 11,559 | 103,164 | 78,998 | 43,692 | 19,954 |
| Go, 16 | 77,172 | 56,653 | 11,471 | 86,798 | 51,536 | 43,506 | 19,945 |
| Go, default | 72,504 | 44,333 | 11,364 | 62,075 | 44,897 | 42,281 | 19,954 |

### 99th percentile latency in milliseconds

Each number is the median of the two process percentiles. The raw file also includes p95, startup, CPU time and memory where available.

| Target | Sync 8 | Mixed 8 | Delay 8 | Sync 32 | Mixed 32 | Delay 32 | Paced 32 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 0.201 | 0.328 | 3.273 | 0.606 | 1.208 | 3.254 | 4.654 |
| V8 · Voyd | 0.199 | 0.320 | 3.279 | 0.638 | 1.179 | 3.256 | 4.642 |
| Wasmtime AOT · TS | 0.152 | 0.299 | 3.302 | 0.542 | 0.949 | 3.279 | 4.844 |
| Wasmtime AOT · Voyd | 0.154 | 0.296 | 3.275 | 0.537 | 0.932 | 3.279 | 4.754 |
| Wasmtime JIT · TS | 0.149 | 0.298 | 3.282 | 0.534 | 0.969 | 3.270 | 4.726 |
| Wasmtime JIT · Voyd | 0.150 | 0.299 | 3.294 | 0.531 | 0.954 | 3.268 | 4.901 |
| JavaScript | 0.191 | 0.301 | 3.270 | 0.597 | 1.058 | 3.298 | 4.716 |
| Rust | 0.116 | 0.271 | 3.293 | 0.411 | 1.078 | 3.258 | 4.533 |
| Rust, poll | 0.133 | 0.271 | 3.292 | 0.456 | 0.867 | 3.260 | 4.367 |
| Go, 1 | 0.212 | 0.333 | 3.303 | 0.853 | 1.068 | 3.361 | 4.989 |
| Go, 2 | 0.170 | 0.275 | 3.313 | 0.734 | 1.057 | 3.279 | 4.980 |
| Go, 4 | 0.159 | 0.274 | 3.307 | 0.597 | 0.926 | 3.284 | 4.691 |
| Go, 8 | 0.198 | 0.313 | 3.315 | 0.833 | 1.182 | 3.371 | 4.948 |
| Go, 16 | 0.247 | 0.425 | 3.321 | 1.070 | 2.206 | 2.938 | 5.395 |
| Go, default | 0.316 | 0.574 | 3.324 | 1.700 | 2.491 | 3.080 | 5.244 |

## Individual HTTP routes

The [route mix](../../README.md#effectful-and-json-requests) is 25% local, 15% synchronous lookup, 10% each file, upstream and small JSON, then 15% each cart and checkout. Mixed and sync are independent reruns. Both experiments use eight connections and zero added upstream delay. The SDK experiment loads the application through the ordinary Node path, running both orders in each of two rounds for four processes per target and route. The paired experiment uses the server suite's prebuilt artifacts, reversing target order for the second of two processes. The two sets of controls are retained separately.

Across 288 processes, the driver checked 41,475,456 responses. Each cell is requests per second. [Per-process rates, latencies and lookup counts](routes.csv)

### Prebuilt targets

| Target | Local | Effect | File | Upstream | JSON | Cart | Checkout | Mixed | Sync |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 119,073 | 110,820 | 75,336 | 49,181 | 108,487 | 100,033 | 43,410 | 72,385 | 103,695 |
| V8 · Voyd | 119,505 | 107,935 | 76,427 | 49,170 | 107,739 | 98,927 | 43,629 | 72,420 | 104,971 |
| Wasmtime AOT · TS | 121,503 | 119,506 | 75,622 | 64,448 | 114,186 | 111,820 | 61,473 | 82,989 | 116,978 |
| Wasmtime AOT · Voyd | 121,509 | 116,328 | 74,048 | 63,714 | 118,398 | 112,486 | 61,215 | 83,844 | 116,771 |
| Wasmtime JIT · TS | 120,367 | 117,026 | 75,248 | 63,842 | 114,402 | 113,260 | 61,391 | 81,897 | 117,052 |
| Wasmtime JIT · Voyd | 123,477 | 114,801 | 75,420 | 63,237 | 118,924 | 111,547 | 61,113 | 81,387 | 117,396 |
| JavaScript | 122,461 | 123,647 | 77,722 | 54,766 | 104,523 | 98,794 | 47,529 | 78,181 | 110,361 |
| Rust | 139,894 | 142,286 | 75,634 | 55,065 | 133,231 | 137,780 | 57,359 | 68,226 | 133,800 |
| Rust, poll | 134,782 | 132,869 | 76,439 | 54,160 | 131,733 | 130,790 | 56,171 | 68,250 | 130,272 |
| Go, 1 | 116,146 | 113,085 | 114,362 | 56,229 | 112,796 | 92,466 | 48,333 | 81,739 | 108,033 |

### SDK targets

| Target | Local | Effect | File | Upstream | JSON | Cart | Checkout | Mixed | Sync |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 · TS | 115,922 | 112,639 | 77,097 | 49,375 | 107,512 | 101,257 | 43,850 | 71,427 | 107,730 |
| V8 · Voyd | 116,020 | 110,456 | 78,209 | 49,282 | 109,931 | 101,384 | 43,920 | 71,517 | 103,062 |
| JavaScript | 116,991 | 122,201 | 79,240 | 55,613 | 107,545 | 98,940 | 47,894 | 79,532 | 109,955 |

### JSON field order and spacing

The client [varies the encoding](../../requests/cases.mjs) without changing the orders or the expected replies. Reordered JSON reverses the order of the top-level properties and each line's fields. Pretty JSON indents by two spaces. The compact results come from the route comparison above. The other formats use the same two-round protocol. We checked all responses and verified that changing the encoding left the lookup counts unchanged.

Each cell lists median requests/s for **compact / reordered / pretty** JSON. The [process records](wire-format.csv) include latency, memory and CPU measurements for all three formats. The SDK runs compile at server startup. In the prebuilt runs the Voyd servers use the same artifacts for all three formats.

| Run | Target | JSON | Cart | Checkout | Mixed |
| --- | --- | ---: | ---: | ---: | ---: |
| SDK | V8 · TS | 107,512 / 105,497 / 105,466 | 101,257 / 93,737 / 94,140 | 43,850 / 42,264 / 42,160 | 71,427 / 70,658 / 70,480 |
| SDK | V8 · Voyd | 109,931 / 107,841 / 107,405 | 101,384 / 94,745 / 94,059 | 43,920 / 42,409 / 42,360 | 71,517 / 71,498 / 70,828 |
| SDK | JavaScript | 107,545 / 106,394 / 106,239 | 98,940 / 100,188 / 99,249 | 47,894 / 47,541 / 47,340 | 79,532 / 78,192 / 78,838 |
| Prebuilt | V8 · TS | 108,487 / 104,067 / 106,865 | 100,033 / 92,714 / 91,896 | 43,410 / 42,305 / 41,852 | 72,385 / 69,747 / 70,464 |
| Prebuilt | V8 · Voyd | 107,739 / 107,344 / 104,927 | 98,927 / 92,107 / 91,392 | 43,629 / 42,277 / 41,885 | 72,420 / 70,521 / 70,774 |
| Prebuilt | Wasmtime AOT · TS | 114,186 / 120,821 / 121,836 | 111,820 / 114,158 / 110,079 | 61,473 / 60,916 / 59,987 | 82,989 / 82,292 / 83,666 |
| Prebuilt | Wasmtime AOT · Voyd | 118,398 / 118,829 / 124,283 | 112,486 / 112,579 / 110,678 | 61,215 / 61,169 / 59,553 | 83,844 / 82,081 / 83,085 |
| Prebuilt | Wasmtime JIT · TS | 114,402 / 119,320 / 119,388 | 113,260 / 112,755 / 109,238 | 61,391 / 60,864 / 60,697 | 81,897 / 81,089 / 83,815 |
| Prebuilt | Wasmtime JIT · Voyd | 118,924 / 118,309 / 126,357 | 111,547 / 114,137 / 108,686 | 61,113 / 61,098 / 61,755 | 81,387 / 81,171 / 81,142 |
| Prebuilt | JavaScript | 104,523 / 105,549 / 106,437 | 98,794 / 99,740 / 100,002 | 47,529 / 48,022 / 47,921 | 78,181 / 77,836 / 77,744 |
| Prebuilt | Rust | 133,231 / 131,916 / 136,861 | 137,780 / 142,779 / 132,593 | 57,359 / 56,953 / 56,843 | 68,226 / 68,141 / 67,702 |
| Prebuilt | Rust, poll | 131,733 / 124,649 / 137,713 | 130,790 / 128,171 / 128,249 | 56,171 / 55,378 / 55,077 | 68,250 / 67,881 / 67,201 |
| Prebuilt | Go, 1 | 112,796 / 109,362 / 115,533 | 92,466 / 93,073 / 88,635 | 48,333 / 48,759 / 47,561 | 81,739 / 82,819 / 82,717 |

## Wasmtime heap and request handlers

The original `effect` test exposed a regression on both native paths. Each HTTP request calls a synchronous in-memory grant. With the same server code and collector, the TypeScript build settled at a 128 KiB GC heap and the Voyd build stayed at 64 KiB. In both orders the smaller heap collected frequently enough to swamp the cost of the handler.

We repeated the full suite with a [shared reservation when the host binds a handler](../../../../native/crates/wasmtime/src/calls.rs). The host asks for 256 KiB of total GC capacity, once per instance when successful. Larger heaps keep their capacity. The change applies to both compilers, allows normal Wasmtime growth and tolerates a denied reservation. It adds up to 192 KiB of capacity to these instances. Compiler runs leave this code path unused.

The table gives median requests/s, final GC capacity in KiB and peak process RSS in MiB for the production servers. Each cell covers two processes, one in each order. The [before and after records](heap-routes.csv) include every native route, response counts, checksums of the unchanged Wasm, CPU time and latency.

| Memory lookup | Before/s | Reserved/s | KiB before | KiB reserved | RSS before | RSS reserved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Wasmtime AOT · TS | 120,234 | 119,506 | 128 | 256 | 7.4 | 7.5 |
| Wasmtime AOT · Voyd | 74,190 | 116,328 | 64 | 256 | 7.2 | 7.4 |
| Wasmtime JIT · TS | 116,343 | 117,026 | 128 | 256 | 18.5 | 18.6 |
| Wasmtime JIT · Voyd | 73,047 | 114,801 | 64 | 256 | 19.5 | 19.6 |

The original gap was about 38% in both modes. After the reservation, the Voyd build trailed by 2.7% with AOT and 1.9% with JIT. Peak resident memory remained around 20 MiB in the JIT processes. These are two-run comparisons.

### Isolating the heap size

For this control we loaded the same release Wasm through the Wasmtime JIT. We varied initial GC capacity explicitly on the earlier host, then tested the new reservation with both default and larger heaps. Request rate, server CPU time per timed request and peak RSS are medians of untraced runs, two before and three after. They use 24,000 warmups and 120,000 timed requests per process. The last two columns come from a separate trace of 24,000 timed requests after 12,000 warmups. Collection time excludes finding stack roots. Trace logging affects throughput, so those processes only supply collection statistics.

| Host | Start KiB | Compiler | Final KiB | Req/s | CPU µs | RSS MiB | GC count | GC ms |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | Default | TypeScript | 128 | 121,955 | 8.17 | 19.1 | 428 | 1.79 |
| Before | Default | Voyd | 64 | 72,409 | 13.80 | 19.6 | 36,000 | 148.36 |
| Before | 128 | TypeScript | 128 | 115,089 | 8.65 | 18.9 | 429 | 1.87 |
| Before | 128 | Voyd | 128 | 118,977 | 8.37 | 20.0 | 418 | 1.81 |
| Before | 256 | TypeScript | 256 | 116,322 | 8.56 | 18.8 | 136 | 0.62 |
| Before | 256 | Voyd | 256 | 119,195 | 8.35 | 20.0 | 140 | 0.63 |
| Before | 512 | TypeScript | 512 | 117,746 | 8.45 | 19.2 | 58 | 0.28 |
| Before | 512 | Voyd | 512 | 120,181 | 8.28 | 20.1 | 60 | 0.28 |
| Before | 1024 | TypeScript | 1024 | 115,924 | 8.59 | 19.7 | 27 | 0.15 |
| Before | 1024 | Voyd | 1024 | 119,882 | 8.31 | 20.6 | 28 | 0.14 |
| Reserved | Default | TypeScript | 256 | 118,074 | 8.44 | 18.9 | 136 | 0.61 |
| Reserved | Default | Voyd | 256 | 116,555 | 8.55 | 19.8 | 140 | 0.61 |
| Reserved | 1024 | TypeScript | 1024 | 119,908 | 8.30 | 19.6 | 27 | 0.14 |
| Reserved | 1024 | Voyd | 1024 | 115,983 | 8.57 | 20.6 | 28 | 0.14 |

Moving to 128 KiB already removed most of the slowdown. At 256 KiB, the number of collections fell by another two thirds. Raising it to 512 KiB or 1 MiB produced little further change in request rate. The reservation leaves space for request values alongside long-lived captures. We would revisit it if many simultaneous server instances made the extra capacity significant.

[46 heap control runs](heap-experiment.csv) · [Measurement method](reproduce.md#native-heap-control)

## Longer HTTP runs

We repeated three cases because the short Node SDK and prebuilt runs differed on synchronous traffic. The first protocol pooled 120,000 timed responses after 24,000 warmups per process. Here each process serves **120,000 warmups and 360,000 timed requests**. Both use eight connections, compact JSON, seed 73, and zero added upstream delay. The SDK and prebuilt comparisons each have four fresh processes per target and case, with two in each order. The two runs use different process startup paths. Only prebuilt Voyd targets load the Wasm directly.

The table shows median requests/s and p99 latency across the four process measurements. The [156 process summaries](steady-http.csv) also show first, middle and last five-batch throughput to help identify changes over time. The driver verified 74,883,744 responses, including 56,160,000 timed ones.

| Run | Target | Sync/s | JSON/s | Mixed/s | Sync p99 ms | JSON p99 ms | Mixed p99 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SDK | V8 · TS | 115,107 | 117,974 | 76,394 | 0.186 | 0.183 | 0.266 |
| SDK | V8 · Voyd | 115,396 | 118,399 | 76,793 | 0.187 | 0.183 | 0.267 |
| SDK | JavaScript | 122,086 | 114,046 | 83,176 | 0.183 | 0.190 | 0.269 |
| Prebuilt | V8 · TS | 112,659 | 116,272 | 76,090 | 0.193 | 0.186 | 0.283 |
| Prebuilt | V8 · Voyd | 113,844 | 115,252 | 75,884 | 0.190 | 0.190 | 0.290 |
| Prebuilt | Wasmtime AOT · TS | 128,270 | 136,275 | 87,334 | 0.140 | 0.125 | 0.281 |
| Prebuilt | Wasmtime AOT · Voyd | 130,734 | 134,884 | 87,149 | 0.139 | 0.125 | 0.285 |
| Prebuilt | Wasmtime JIT · TS | 127,574 | 137,459 | 86,094 | 0.140 | 0.124 | 0.279 |
| Prebuilt | Wasmtime JIT · Voyd | 127,345 | 138,473 | 84,791 | 0.140 | 0.123 | 0.280 |
| Prebuilt | JavaScript | 122,319 | 112,733 | 83,226 | 0.182 | 0.191 | 0.269 |
| Prebuilt | Rust | 164,088 | 159,053 | 69,237 | 0.112 | 0.112 | 0.267 |
| Prebuilt | Rust, poll | 164,925 | 159,090 | 69,717 | 0.120 | 0.115 | 0.265 |
| Prebuilt | Go, 1 | 116,174 | 123,898 | 86,533 | 0.202 | 0.192 | 0.282 |

### Sensitivity to warmup

On synchronous traffic through the SDK the short comparison put the Voyd build **4.3% behind** the seed. Throughput rose during the timed portion for all three targets. After longer warmup the two compiler builds were within 0.3%. The difference matters for short-lived servers. These runs cannot isolate startup, JIT tiering and machine load as separate causes.

For each protocol the table compares the median rates of the first and last timed batches with the median pooled rate over four processes. Each [batch](sdk-warmup.csv) has 24,000 requests. All rates are requests per second.

| Run | Target | First batch | Last batch | Whole process |
| --- | --- | ---: | ---: | ---: |
| Short | V8 · TS | 102,709 | 116,932 | 107,730 |
| Short | V8 · Voyd | 99,577 | 111,688 | 103,062 |
| Short | JavaScript | 105,901 | 120,030 | 109,955 |
| Long | V8 · TS | 114,548 | 115,559 | 115,107 |
| Long | V8 · Voyd | 111,964 | 115,064 | 115,396 |
| Long | JavaScript | 122,552 | 122,771 | 122,086 |

## Prepared HTTP callbacks

The [callback benchmark](../../selfhost/requests.mjs) independently rebuilds the mixed service at both optimization levels. Before running, it checks that all four artifacts have the same 2 scalar callbacks, 5 request adapters and 2 writers. Each result is a median across four processes with seed 73, eight connections and no upstream delay. The process order rotates between builds and reverses between engines.

[Hashes, batch samples, response and lookup counts](callbacks.json)

| Engine | Level | Requests/s TS / Voyd | p95 ms TS / Voyd | p99 ms TS / Voyd |
| --- | --- | ---: | ---: | ---: |
| V8 | release | 70,845 / 71,975 | 0.209 / 0.200 | 0.323 / 0.316 |
| V8 | voyd | 70,954 / 71,335 | 0.206 / 0.206 | 0.323 / 0.321 |
| Wasmtime AOT | release | 81,857 / 81,985 | 0.202 / 0.203 | 0.294 / 0.296 |
| Wasmtime AOT | voyd | 81,460 / 81,620 | 0.202 / 0.202 | 0.295 / 0.294 |
| Wasmtime JIT | release | 81,299 / 81,076 | 0.203 / 0.205 | 0.292 / 0.295 |
| Wasmtime JIT | voyd | 81,579 / 81,541 | 0.203 / 0.203 | 0.295 / 0.295 |

## Engines and collectors

The [engine harness](../../wasmtime/engines.mjs) runs each compiler's release Wasm under V8 and Wasmtime 51, changing only the driver and collector. Each compiler ran separately. Within a build, engine order alternates across four rounds. Wasmtime uses a copying collector, deferred reference counting (DRC) or Null. **Null does no reclamation.** It is a diagnostic configuration for bounded runs.

### Steady frames

These are medians across four processes with 60 warmup and 60 timed frames per process. Within each process the driver takes a median across frames, verifying both RGB hashes. V8 uses the engine harness here so it can be compared to Wasmtime. The earlier application table uses the ordinary language driver.

The Wasmtime driver precompiles and reloads both the application and its bridge for AOT, DRC and Null. The JIT path builds both directly from Wasm with the same copying collector as the AOT control. Frame timing excludes both kinds of setup. We ran the full renderer group again after adding JIT and checked that every input Wasm file retained its original hash.

[Frame and setup times](engine-ray.csv) · [First run before adding JIT](engine-ray-first.csv) · [V8 memory measurements](engine-memory.json)

| Engine | TypeScript ms | Voyd ms | TS / Voyd |
| --- | ---: | ---: | ---: |
| V8 | 8.200 | 5.175 | 1.58× |
| Wasmtime copying AOT | 17.000 | 7.576 | 2.24× |
| Wasmtime copying JIT | 17.013 | 7.569 | 2.25× |
| Wasmtime DRC | 17.126 | 7.784 | 2.20× |
| Wasmtime Null | 17.137 | 8.187 | 2.09× |

The following setup measurements sum module and bridge costs within each process before taking medians. AOT creates the native image in that process. A deployed AOT application can do that work at build time. JIT has no separate deserialization step.

| Host | Build | Translate ms | Deserialize ms | Instantiate ms |
| --- | --- | ---: | ---: | ---: |
| Wasmtime copying AOT | TypeScript | 14.217 | 0.164 | 0.075 |
| Wasmtime copying AOT | Voyd | 13.498 | 0.163 | 0.074 |
| Wasmtime copying JIT | TypeScript | 14.253 | — | 0.072 |
| Wasmtime copying JIT | Voyd | 13.529 | — | 0.072 |

### V8 without optimization

The default build is substantially slower for this workload. In a short control with 10 warmups and 12 measured frames, TypeScript-built code took 557.55 ms per frame by default and 8.25 ms at release. The Voyd build took 479.39 ms and 5.25 ms respectively. Each configuration here has one process. The steady comparison above uses release for every platform.

A separate 10 + 12 frame run samples the change in V8's total allocated bytes around each render. This measures allocation volume, including runtime overhead. Peak live memory can differ substantially. The JavaScript reference ran once per compiler group.

| Renderer | TS group B/frame | Voyd group B/frame |
| --- | ---: | ---: |
| Release | 692,548 | 668,236 |
| Default | 5,917,843,108 | 3,510,067,976 |
| JavaScript | 204,776,864 | 204,802,560 |

### Isolated operations

Each number is nanoseconds per call, including the loop and adapter. Pairs show **TS / Voyd**. A call may do thousands of operations. For example, the records loop alternates 4,096 and 4,097 iterations. Compare within a row. The harness checks all 12 batch sums in each process and takes the median of the last eight batches. These tables give the median across four processes.

[Counts, input sizes and process medians](kernels.csv) · [Voyd source](../../wasmtime/kernels.voyd)

| Kernel | V8 | Wasmtime copying AOT | Wasmtime DRC | Wasmtime Null |
| --- | ---: | ---: | ---: | ---: |
| scalar | 3.8 / 3.7 | 13.3 / 13.4 | 13.3 / 13.4 | 13.3 / 13.3 |
| records | 11,736.1 / 11,739.4 | 12,909.6 / 12,882.9 | 12,906.8 / 12,880.9 | 12,908.1 / 12,879.1 |
| numeric | 6,238.4 / 5,222.5 | 10,617.8 / 6,507.8 | 14,374.0 / 10,023.9 | 12,433.6 / 7,814.6 |
| graph | 7,442.1 / 5,727.5 | 11,213.2 / 10,600.3 | 92,724.6 / 83,087.2 | 9,124.4 / 8,651.7 |
| local | 4,967.5 / 4,661.1 | 5,798.4 / 5,904.5 | 96,787.9 / 98,073.7 | 6,690.3 / 6,903.2 |
| foreign | 2,867.1 / 2,710.0 | 3,348.0 / 3,030.9 | 40,066.8 / 39,747.4 | 3,969.0 / 3,400.5 |
| json | 238.5 / 223.9 | 345.5 / 298.1 | 594.2 / 300.8 | 314.4 / 298.5 |
| cart | 588.0 / 581.5 | 989.0 / 969.7 | 2,210.1 / 2,270.0 | 913.3 / 901.2 |

The extra Wasmtime copying runs vary how values cross the host boundary in the JSON and cart kernels, from individual rows through packed records and generated codecs.

| Kernel | Rows | Packed | Decode | Encode | Both |
| --- | ---: | ---: | ---: | ---: | ---: |
| json | 226.5 / 177.1 | 225.9 / 174.4 | 234.9 / 182.7 | 333.8 / 294.9 | 345.5 / 298.1 |
| cart | 999.8 / 967.5 | 833.1 / 809.1 | 892.3 / 868.8 | 940.8 / 917.7 | 989.0 / 969.7 |

### Experimental HTTP host

The [prototype](../../wasmtime/requests.mjs) varies transfers and codecs under the mixed workload. DRC and Null use both generated codecs. Copying is the default for the other Wasmtime rows. The JS and Rust references ran independently with each compiler group. The ordinary SDK and production native hosts have separate measurements above.

[Per-process samples and receipt counts](engine-http.csv)

| Configuration | Requests/s TS / Voyd | p95 ms TS / Voyd | p99 ms TS / Voyd |
| --- | ---: | ---: | ---: |
| JavaScript | 77,901 / 77,613 | 0.194 / 0.194 | 0.299 / 0.298 |
| V8 SDK | 71,950 / 71,755 | 0.201 / 0.202 | 0.309 / 0.309 |
| Rust | 67,766 / 67,573 | 0.239 / 0.237 | 0.272 / 0.272 |
| Wasmtime rows | 69,571 / 69,239 | 0.234 / 0.231 | 0.275 / 0.273 |
| Wasmtime packed | 68,621 / 69,471 | 0.236 / 0.229 | 0.276 / 0.273 |
| Wasmtime decode | 68,830 / 68,768 | 0.239 / 0.235 | 0.276 / 0.275 |
| Wasmtime encode | 69,509 / 69,268 | 0.231 / 0.232 | 0.275 / 0.275 |
| Wasmtime both | 69,085 / 68,898 | 0.235 / 0.231 | 0.277 / 0.274 |
| Wasmtime DRC | 77,084 / 77,329 | 0.255 / 0.253 | 0.306 / 0.305 |
| Wasmtime Null | 69,093 / 68,896 | 0.234 / 0.232 | 0.275 / 0.274 |

## Portable adapters

The [adapter benchmark](../../adapters/README.md) runs one Voyd program against the same Rust providers on each host. Six processes per case alternate direction. The TypeScript-built guest calibrates each warm loop to approximately 350 ms, then the Voyd-built guest does the same number of calls. A quarter as many calls warm the process. Each pair is **TS / Voyd** in microseconds per operation, taken from the guest's millisecond timer. Cold times below are for a full process making one scalar call.

[TS samples](adapters/voyd.csv) · [Voyd samples](adapters/voyd-selfhost.csv) · [Rust provider allocation probe](adapters/allocations.csv)

The [TS build](adapters/voyd.sha256) and [Voyd build](adapters/voyd-selfhost.sha256) produced different guest binaries and used the same Rust provider binary.

| Operation | V8 | Wasmtime AOT | Wasmtime JIT |
| --- | ---: | ---: | ---: |
| scalar | 0.163 / 0.161 | 0.278 / 0.279 | 0.278 / 0.281 |
| bytes4096 | 4.997 / 4.997 | 1.420 / 1.430 | 1.441 / 1.454 |
| bytes65536 | 80.874 / 80.994 | 17.303 / 17.386 | 16.704 / 17.322 |
| rows32 | 34.283 / 33.972 | 53.900 / 54.131 | 54.761 / 54.840 |
| markdown | 34.070 / 33.853 | 43.333 / 43.519 | 43.688 / 43.750 |

Cold wall time includes the CLI or native image, provider loading, the call and process shutdown. The separate startup experiment compares shipped bindings and bindings generated at startup on Node. Host CPU and peak RSS in the sample files include warmup and shutdown.

[TS startup](adapters/voyd-startup.csv) · [Voyd startup](adapters/voyd-selfhost-startup.csv) · [TS sizes](adapters/voyd-sizes.csv) · [Voyd sizes](adapters/voyd-selfhost-sizes.csv)

| Cold process | TS ms | Voyd ms | TS peak MiB | Voyd peak MiB |
| --- | ---: | ---: | ---: | ---: |
| V8 | 94.05 | 94.06 | 84.52 | 84.35 |
| Wasmtime AOT | 4.60 | 4.25 | 10.25 | 10.14 |
| Wasmtime JIT | 204.04 | 206.73 | 38.67 | 38.43 |
| V8 shipped | 95.57 | 95.15 | 84.55 | 84.30 |
| V8 generated | 215.08 | 214.27 | 178.45 | 178.41 |

| File | TS bytes | Voyd bytes |
| --- | ---: | ---: |
| app.wasm | 64,833 | 40,425 |
| values.wasm | 33,712 | 33,712 |
| values.wasm.mjs | 33,069 | 33,069 |
| renderer.wasm | 767,941 | 767,941 |
| renderer.wasm.mjs | 30,630 | 30,630 |
| aot | 7,391,872 | 7,391,872 |
| jit | 15,331,904 | 15,315,392 |
