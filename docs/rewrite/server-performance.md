# Server performance on Bunny

**Historical baseline.** This study predates the five release optimizations. The [production follow-up](release-performance.md) compares the unchanged SDK application with the original and rebuilt scalar prototypes and includes new CPU and allocation measurements.

**Reasonable parity with Node is plausible for closed, numeric GET handlers.** Stock Voyd served about 48,000 requests/s against 115,000–117,000 for JavaScript in the original comparison. A controlled scalar-entry prototype reached 91–96% of its contemporaneous idiomatic JS controls across four runs, with p95 within 6%. No variant showed a repeatable lead. [The matched listener results](#the-node-target) separate what was demonstrated from what still needs compiler and SDK work.

**First, reduce per-request task and cancellation work for provably synchronous routes.** Then specialize typed conversion across the whole request path. The compiled arithmetic is a small part of this service's CPU cost. The existing SDK still needs its general path for effects, custom conversions and less predictable data.

## Baseline and scope

I ran the [six-language comparison](../../apps/benchmarks/README.md#measured-example) at `ee84f991` in both orders on Bunny, an Apple M5 Ultra. Voyd and JavaScript used the same Node 26.15.1 executable with V8 14.6.202.34-node.59. The production compiler, runtime, SDK and server application stayed unchanged throughout this study. The separate [profiling tools](../../apps/benchmarks/profile/) started at `457ce76f`. The matched Node experiments are a separate extension of those tools.

| Target | Requests/s across orders | Batch p95 range, ms |
| --- | ---: | ---: |
| Voyd | 47,391–48,124 | 0.282–0.294 |
| JavaScript | 114,819–116,535 | 0.142–0.145 |
| Rust | 120,541–125,235 | 0.110 |
| Swift | 98,520–99,785 | 0.122–0.148 |
| Java | 67,951–68,758 | 0.147 |
| Go | 103,929–111,706 | 0.149–0.160 |

Each application has one request worker. Four separate load-generator workers drive eight persistent loopback HTTP/1.1 connections with one outstanding request per connection. The [client](../../apps/benchmarks/runner/client.mjs) mixes 20% product lookups with 80% twelve-line cart quotes over a 512-product catalog. Cart IDs, zones and membership flags vary. The quote caps quantities at stock and computes prices, discount, tax and shipping. Each process receives seven preflight cases including 404 and 422, 24,000 warmup requests and five batches of 24,000. Every status, JSON content type and decoded body is checked outside timing. Each reported rate and p95 is the median of five batch rates or percentiles. The p95 includes waiting for the server and receiving the full body.

These are closed-loop results with a local client. There is no TLS, external I/O, request body or awaited application effect. The numbers include each language's HTTP and serialization stack. They cannot predict saturation under an open-loop arrival rate, real network delays, database waits, a different engine, or multicore scaling. Reversing the order gives a sensitivity check. Two runs cannot establish a confidence interval.

## What costs CPU and memory

Separate counter runs sampled the server process during four post-warmup batches. The primary Voyd thread used **21.16 µs per request**, compared with **8.40 µs** in JS. Process CPU including helper threads was 23.42 and 8.68 µs respectively. V8 allocated about **44,033 bytes per Voyd request** and **5,138 bytes per JS request**. This is allocation traffic, distinct from retained memory, native RSS or bytes sent. GC events occupied 3.9% and 1.4% of the respective batch intervals. Eliminating pauses alone would recover little of the gap. Building, validating, copying and discarding temporary objects costs CPU between collections too.

A separate Inspector CPU run sampled every 200 µs. The following groups partition 7,205 non-idle Voyd ticks. The heap run sampled every 16 KiB, including objects later collected. [Classification](../../apps/benchmarks/profile/summary.mjs) uses the leaf function and file, with unclassified helpers inheriting the nearest classified caller. Inlining, anonymous VM helpers and JIT attribution limit precision.

| Voyd server work | Non-idle CPU samples | Approximate sampled allocation, B/request |
| --- | ---: | ---: |
| Node HTTP, sockets and streams | 28.5% | 3,514 |
| Cancellation and task lifecycle | 17.4% | 11,388 |
| Typed data conversion and record branding | 16.3% | 10,652 |
| SDK listener, routing, readers and response preparation | 10.6% | 7,265 |
| Invocation and JS bridge | 6.5% | 9,761 |
| JS-to-Wasm wrappers | 2.7% | See invocation |
| Wasm functions, including runtime helpers | 3.2% | See invocation |
| JSON output policy | 3.1% | Included in callers |
| GC | 3.4% | — |
| Other and unattributed | 8.3% | 737 |

The sampler charges roughly 7 KB per request to the invocation group and almost none directly to Wasm. The isolated handler measurements below show substantial allocation inside the Wasm call, consistent with attribution to its JS caller. The JS control had 1,703 non-idle CPU ticks, of which 77.6% were attributed to Node HTTP and streams. Socket writes alone were the largest individual Voyd CPU site. Different runs supply the allocation, CPU and wall-time numbers. They should not be added together.

## Inside a single request

The [stage probe](../../apps/benchmarks/profile/micro.mjs) captures the registered closures, real catalog and prepared SDK readers. It rotates through 256 inputs per endpoint, checks the full router response against the component paths, warms up once and measures five rounds of 16,384 calls per stage in alternating order. Times are median server-thread CPU µs per operation. Allocation is V8's cumulative allocation delta per operation. These isolated timings overlap, exclude network I/O and use prebuilt inputs. The router receives an in-memory GET and signal. A harness-only read took 0.003 µs.

| Stage | Product µs | Quote µs | Quote B/op |
| --- | ---: | ---: | ---: |
| Parse request target | 0.302 | 0.643 | 1,234 |
| Read validated path/query into typed records | 0.782 | 1.580 | 7,881 |
| Pack callback arguments | 0.369 | 0.720 | 1,723 |
| Wasm `$apply` with prepacked args, including handler | 0.064 | 0.613 | 6,735 |
| Unpack callback result | 0.858 | 1.352 | 2,467 |
| Complete ordinary invocation including the three preceding stages | 1.375 | 2.854 | 11,239 |
| Specialized numeric invocation from scalar JS inputs | 0.306 | 1.015 | 7,491 |
| Convert result to public host data | 0.737 | 1.097 | 6,364 |
| JSON output with Voyd policy | 0.178 | 0.273 | 221 |
| Plain JSON output on these validated integers | 0.035 | 0.055 | 116 |
| Full response encoding including conversion and JSON | 1.054 | 1.601 | 6,725 |
| Empty request task, separate control | 3.788 | 4.771 | 7,728 |
| Full router including tasks, conversion and callback | 9.257 | 13.608 | 37,574 |

**Boundary and serialization.** Counting actual exported calls on one untimed request gave 16 for packing, one application and 37 for unpacking a product. A quote used 30, one and 55 respectively. A single i32 box/unbox pair cost about 0.014 µs including the harness. The 86 calls on the quote have different costs, so multiplying that pair timing by the count would be misleading. The JS bridge traverses graphs, maps tokens, rebrands records and builds temporary vectors. The response then traverses a typed data plan before JSON serialization. Plain JSON is safe for these finite integers. Bytes, i64, optional values, variants and custom conversions need the full policy or a proven equivalent. The GET requests do no JSON body parsing. The request cost here is strict target decoding, scalar checks and record construction.

**Effects and scheduling.** Registration suspends the server once. Both route signatures have empty effect lists and are non-suspending, which the probe asserts. `Invocation.invoke` takes the direct result path. There is no per-request resumption, fork, adapter callback or continuation scheduler loop. The listener still constructs cancellation state, combines signals and sets up a task group through `withRequest`. The empty task measures sensitivity to per-request setup. Its cost overlaps the router measurement. The two empty-task results differ with allocation and GC history. Optimizing stack switching cannot directly remove this setup.

**Code generation and collections.** The optimized quote body contains boxed scalar operations, `op.field`, `op.array_get` and an optional test. The loop is direct and does not dispatch through a user trait witness. Only 19 of 7,205 non-idle samples landed directly in `field` and 35 in `op.array_get`. Inlined work can appear elsewhere. Binaryen optimization off gave 0.579 µs for the isolated quote application versus 0.613 µs on, too small a difference to draw a general conclusion. Reading the same immutable prices and stocks from a compact integer array reduced that stage to 0.366 µs and 5,528 B. The original array still serves product lookups. This changes the data layout and adds unpack arithmetic, so it cannot isolate field lookup alone. Even free handler execution at the observed 80/20 mix would save only about 0.50 µs in this stage, before any secondary GC benefit.

## End-to-end isolation experiments

These are fresh, uninstrumented HTTP runs with the original response oracle. The first run proceeded down the table and the second went up it. CPU and bytes are medians from separate instrumented runs. A dash means no separate counter run. Only the stock rows represent shipped code. The other rows describe isolated experiments.

| Variant | Req/s | Reverse req/s | p95 ms | Reverse p95 ms | Thread µs/req | B/req |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `voyd` | 47,720 | 48,072 | 0.272 | 0.270 | 21.16 | 44,033 |
| `control` | 49,044 | 48,881 | 0.262 | 0.254 | — | — |
| `noopt` | 48,439 | 48,741 | 0.279 | 0.263 | — | — |
| `packed` | 49,475 | 49,054 | 0.252 | 0.272 | — | — |
| `pure` | 57,604 | 57,144 | 0.208 | 0.214 | 17.55 | 35,466 |
| `bridge` | 53,429 | 52,597 | 0.235 | 0.235 | 19.13 | 39,953 |
| `bridge-pure` | 62,887 | 63,655 | 0.191 | 0.188 | 15.90 | 32,067 |
| `dto` | 62,068 | 61,518 | 0.208 | 0.235 | 16.30 | 28,133 |
| `codec` | 75,584 | 73,531 | 0.191 | 0.197 | 13.15 | 23,704 |
| `both` | 95,436 | 94,765 | 0.146 | 0.146 | 10.52 | 15,659 |
| `direct` | 102,262 | 103,908 | 0.151 | 0.148 | 9.68 | 11,098 |
| `direct-packed` | 108,623 | 110,197 | 0.152 | 0.147 | 9.20 | 9,971 |
| `javascript` | 117,456 | 127,137 | 0.149 | 0.140 | 8.40 | 5,138 |

- **Control.** `voyd` and `javascript` launch the standard benchmark commands. `control` compiles the same Voyd source in memory, captures the registered handlers and uses the SDK router and listener. Its small difference from `voyd` bounds how finely to interpret nearby numbers. `noopt` disables optional Wasm optimization. `packed` makes the diagnostic catalog layout change described above. Neither produced a reliable end-to-end gain over the control.
- **Keep the SDK routing and wire checks.** `pure` uses the listener's composite cancellation signal with an isolated, grant-free invocation for closed routes. It checks cancellation on completion and avoids creating a child-capable task group. `bridge` specializes the numeric argument packing and result unpacking only. It keeps both SDK data conversions, path and query readers, task group and JSON policy. `bridge-pure` combines the two. This reached about 63,000 req/s before changing the HTTP decoder or response encoder.
- **Specialize the HTTP path.** `dto` recognizes the canonical workload URLs, validates the numeric and boolean inputs, constructs branded records and uses ordinary callback invocation. It serializes the known integer fields directly. `codec` also caches immutable key vectors, passes fresh values through the Wasm record API and reads the closed result shapes by position. Both still create request tasks. `both` adds the lightweight pure scope. All three keep the SDK listener. Their differences include changes in URL parsing, validation, promises and serialization. They are not isolated estimates for JSON alone.
- **Listener sensitivity.** `direct` runs the same Wasm callback and specialized codec under a synchronous Node HTTP listener with the SDK's normal success headers. `direct-packed` adds the compact catalog. The synchronous listener omits general in-flight tracking and per-request abort plumbing on the measured path. This estimates headroom, without establishing shutdown or cancellation equivalence for arbitrary programs. There was no consistent p95 gain over `both`. Compared with the JS target, this prototype also uses a narrower URL recognizer and different header handling. Their difference cannot be assigned entirely to Wasm.

The [prototype](../../apps/benchmarks/profile/variant.mjs) limits fast decoding to two numeric route shapes and falls back to SDK routing for other targets. The [codec](../../apps/benchmarks/profile/codec.mjs) uses the real immutable capture and calls the original compiled closures. It assumes a known emitted field order, checks a sample schema during registration and uses fresh arguments and output for each request. All variants computed the cart, validated all returned fields and handled the benchmark's invalid IDs and zones. None caches replies. The probes are not general host implementations. A production fast path would require compiler-certified layouts, preservation of grants, panic locations and cancellation, parity on malformed and unusual requests, and a fully tested fallback.

## The Node target

The primary goal is reasonable parity with idiomatic JavaScript on Node. I used **at least 90% of JS throughput and no more than 10% higher p95 in both run orders** as the acceptance threshold for this assessment. This is a proposed engineering threshold. An isolated win in one direction is insufficient.

I repeated the experiment with a [shared Node listener](../../apps/benchmarks/profile/node.mjs). Both engines use the same parser, query validation, JSON serializer, headers and writer, including identical error responses on the tested inputs. The JS control does the calculation with ordinary objects. The Voyd probe presents the existing Voyd functions to the compiler with scalar ID, zone and membership arguments and an explicit immutable catalog. A JS adapter passes those values to the typed Wasm exports, reads the result fields and returns the same status and object to the shared writer. No pricing, tax, stock or discount logic moved out of Wasm.

This models a generated binding for a proven closed route. It eliminates request record construction and the general callback entry. It also bypasses SDK lifecycle machinery and uses the JS benchmark's headers, so comparing it to the SDK directly would conflate several changes. The matched listener checks the benchmark's input domain. It is not a replacement for the SDK's full HTTP contract.

| Matched transport experiment | Req/s | Reverse req/s | p95 ms | Reverse p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Original JS benchmark | 120,465 | 126,131 | 0.147 | 0.141 |
| JS under shared listener | 114,311 | 120,693 | 0.147 | 0.140 |
| Voyd scalar entry under shared listener | 109,118 | 115,386 | 0.155 | 0.144 |
| Voyd scalar entry, compact prices | 110,051 | 112,151 | 0.153 | 0.155 |
| JS compact prices in Int32Array | 121,328 | 126,432 | 0.148 | 0.143 |

The ordinary scalar entry reached **90.6–91.5% of the original JS benchmark** and **95.5–95.6% of the matched JS implementation**. Its p95 was within 6% of both. Compact representation did not reliably improve these results.

A second run added an identical fast recognizer to both engines. It handles the canonical path and query shape without building a URLSearchParams object, falling back to the common parser otherwise. These runs have their own contemporaneous controls.

| Parser sensitivity | Req/s | Reverse req/s | p95 ms | Reverse p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Original JS benchmark | 126,124 | 117,020 | 0.142 | 0.149 |
| JS, common parser | 117,052 | 115,367 | 0.146 | 0.148 |
| Voyd scalar, common parser | 114,872 | 112,490 | 0.140 | 0.145 |
| Voyd scalar, specialized parser | 114,077 | 114,673 | 0.144 | 0.150 |
| JS, specialized parser | 128,549 | 127,163 | 0.142 | 0.143 |
| Voyd scalar, specialized parser and compact catalog | 118,187 | 117,574 | 0.142 | 0.149 |
| JS, specialized parser and compact catalog | 128,208 | 124,715 | 0.142 | 0.140 |

The scalar entry with the common parser reached 91.1–96.1% of the original JS control in this repeat. The compact specialized variant's apparent 0.5% win against the original JS server in reverse order disappeared in forward order. JS gained more from specializing its parser and remained ahead under the same optimization. There is evidence for near parity on these pure routes and no repeatable win.

### What would let Voyd pull ahead?

- **This small service.** The common-parser scalar run trailed idiomatic JS by 0.34–0.86 µs per completion across the four paired observations, using reciprocal throughput. A 5% lead would require roughly 0.75–1.25 µs less per completion, including host work. The isolated Wasm handler averaged about 0.50 µs. Eliminating all its arithmetic alone could not reliably buy a lead. Generate direct route calls and typed multi-value result projections, avoid intermediate records and field-by-field JS accessor calls, and measure the remaining response construction and socket cost. Treat a repeatable lead on this small GET as a stretch goal.
- **Compute-heavy handlers with small inputs and outputs.** A service running batched scoring, inventory aggregation or exact 64-bit counter processing can amortize one boundary crossing over many operations. A kernel that takes 10 µs in JS and 8 µs in Voyd would save 2 µs, enough in principle to cover the measured gap and exceed JS even with the larger total cost. This hypothetical break-even example still needs a measured kernel speedup. Test contiguous unboxed numeric arrays, fixed field offsets, elimination of temporary optionals and proof-based removal of redundant bounds checks. Preserve overflow, ordering and floating-point behavior. Compare with typed arrays and optimized JS on the same engine. Use SIMD only for independently vectorizable work with equivalent results.
- **I/O-heavy services.** Waiting on storage or the network may hide a CPU difference in end-to-end latency. It does not establish a throughput win. Request grants, cancellation and suspension have real costs there. Measure those separately with a fixed service backend and offered load.

Gate an outperformance claim on repeated wins against current idiomatic JS at equal concurrency, identical outputs and no p95 regression. Keep an equally optimized JS control to separate a better generated HTTP binding from a faster language kernel.

## Other peers and production estimates

Rust parity is not a requirement for the Node target. The following comparisons use the original SDK and listener experiments against the six-language baseline, without changing the other languages' stacks.

| Peer | Assessment on this workload |
| --- | --- |
| Java | Plausible to exceed its throughput with specialized conversion alone. Hitting its roughly 0.147 ms p95 also needed the lighter request scope. |
| Swift | The combined prototype was within 10% on throughput. Its 0.146 ms p95 was close to the slower Swift run, but above the faster run's 0.122 ms. |
| Go | The direct listener was close on throughput and p95 in both benchmark orders. The combined SDK listener was close only at the low end of Go's throughput range. |
| Rust | Full parity is unproven. The `direct-packed` case reached about 87–91% of Rust throughput and p95 remained roughly a third higher. Node socket work and the remaining representation overhead matter at this point. |

**Planning ranges.** Keeping the normal SDK validators, an initial target is 57,000–64,000 req/s and 0.19–0.22 ms p95. For the two closed schemas, 77,000–95,000 req/s and roughly 0.15–0.20 ms p95 are a reasonable next experiment. The latter throughput range assumes retaining 75–100% of the observed reduction in reciprocal rate from `control` (20.4 µs/request) to `both` (10.5 µs/request). These numbers measure the interval between completions under load. Response latency is reported separately. The p95 range spans the observed codec and combined results. Against the six-language Voyd baseline that would mean roughly 1.6–2.0× throughput and 30–50% lower p95. These are conditional engineering targets. Extra guards, cold routes, garbage collection and mixed workloads could erase part of the gain. The synchronous 102,000–104,000 result is a stretch target for this application.

## Recommended order

| Priority | Change | Evidence and impact | Effort / risk |
| --- | --- | --- | --- |
| 1 | Prove a route and its conversion hooks cannot suspend or spawn. Reuse the listener's cancellation signal and avoid creating a full task group on that path. | `pure` saved about 3.6 µs of thread CPU and 8.6 KB per request. It also improved p95. | Medium / medium. Test aborts, simultaneous requests, shutdown and grant isolation. Preserve the current task path for effectful handlers. |
| 2 | Compile one typed input and output plan per closed route. Fuse repeated graph traversals and generate schema-specific numeric packers and readers. | `bridge-pure` gives an incremental win. Combining HTTP specialization and the bridge had the largest measured upside, about 95,000 req/s with the pure path. | High / high. Preserve strict decoding, error paths, field order, optional and custom data behavior. Differentially test against the generic path and retain it for unsupported shapes. |
| 3 | Reduce listener promises and cancellation work for fully synchronous responses. | `direct` added roughly 7,000–9,000 req/s over `both` with little tail improvement. | Medium / high. Keep disconnect, stream cleanup, error reporting and graceful shutdown correct. |
| 4 | Profile typed record slots, unboxed collection elements and fewer temporary optionals on a heavier service before changing codegen. | The smaller catalog representation helped the isolated loop. The stock HTTP path barely moved. | High / high. Preserve value semantics, checked arithmetic, layout boundaries and generic fallback. |

The immediate limit is avoidable repeated work. Harder limits include Node HTTP and socket cost, the single application thread, WasmGC references that require explicit host accessors, and the real work of validating untrusted data. Effectful or streaming routes must still preserve task ownership and cancellation. Before extrapolating, repeat with JSON POST bodies, actual suspended I/O, cancellation under load and an open-loop client. This study gives no evidence for removing language checks, replacing the assembler or changing the continuation backend.

## Reproduce

Use the [benchmark prerequisites](../../apps/benchmarks/README.md#run) on an idle host. Run from the repository root. Only Node and the workspace dependencies are required for the profiling commands. The full comparison also needs the four other toolchains. The study imports built SDK internals in disposable child processes. Run `compare` before `micro.mjs` to build the SDK.

```sh
npm ci
npm run bench
npm run bench -- --languages go,java,swift,rust,javascript,voyd --out apps/benchmarks/out/reverse

node apps/benchmarks/profile/run.mjs compare
node apps/benchmarks/profile/matched.mjs
node apps/benchmarks/profile/matched.mjs --routes
node apps/benchmarks/profile/run.mjs observe
node apps/benchmarks/profile/run.mjs counters pure bridge bridge-pure dto codec both direct direct-packed
node apps/benchmarks/profile/summary.mjs voyd javascript pure bridge bridge-pure dto codec both direct direct-packed
node apps/benchmarks/profile/micro.mjs
node apps/cli/bin/voyd.js --opt --emit-wasm-text apps/benchmarks/voyd/server.voyd > /tmp/voyd-server.wat
```

`apps/benchmarks/out/profile/` contains `compare.json`, `matched.json` and `routes.json` with each batch's elapsed time, throughput and percentiles, `micro.json` with the stage samples, and per-target counter and Inspector JSON files. `compare` accepts a list of names for a shorter ordered run saved as `subset.json`. The [observation hook](../../apps/benchmarks/profile/observe.mjs) starts after the seven preflight responses and warmup. CPU and heap sampling cover four batches including short client barriers. The separate counter process measures between first request and last response in each batch with `process.threadCpuUsage`, `process.cpuUsage`, `v8.getHeapStatistics().total_allocated_bytes` and GC performance entries. The final batch allows profile output to flush. All instrumented throughput numbers are excluded from the performance comparison.
