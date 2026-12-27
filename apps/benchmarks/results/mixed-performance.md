# Mixed HTTP performance on Bunny

**Optimized Voyd handled 72,055 requests/s with a 0.2010 ms p95. Idiomatic JavaScript handled 77,880 requests/s with a 0.1951 ms p95.** This reaches 92.5% of Node throughput with a 5.9 µs difference at p95. Including an independent three-round repeat gives **91.9% of JS throughput and 4.8% higher p95**. The repeat alone missed the thresholds. See the [repeat and JSON formats](#sensitivity-to-json-format) and [longer warmup](#longer-warmup) for limits on this result.

The [original mix](request-performance.md) includes real file and HTTP reads, synchronous effects and typed JSON. The Voyd server uses ordinary typed functions and closures. Use `voyd serve server.voyd -o` or `optimize: true` in the SDK. A [runnable POST example](../../../packages/web/README.md#typed-json-across-a-suspension) also shows how to grant a clock.

## Criterion and outcome

The target was at least 90% of JavaScript throughput and at most 110% of its p95 **in both run orders** on the unchanged eight-connection mix, without an artificial delay. A higher throughput ratio and lower latency ratio are better. This is a machine-specific engineering target. All ratios use unrounded values.

| Case | Voyd req/s | Node JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms | p95 ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline (`0c544d3a`) | 32,773 | 79,177 | 41.4% | 0.4486 | 0.1891 | 237.2% |
| Initial implementation (`d4c00db1`) | 72,775 | 78,726 | 92.4% | 0.1978 | 0.1924 | 102.8% |
| Grant and control fixes (`d81237b5`) | 71,244 | 78,389 | 90.9% | 0.2044 | 0.1956 | 104.5% |
| Scheduler fix (`b7e6c9c7`) | 71,101 | 78,665 | 90.4% | 0.2046 | 0.1904 | 107.4% |
| Final (`d5fe8f34`) | 72,055 | 77,880 | 92.5% | 0.2010 | 0.1951 | 103.0% |
| Final, Voyd first | 71,983 | 77,535 | 92.8% | 0.2010 | 0.1914 | 105.0% |
| Final, JavaScript first | 72,126 | 78,159 | 92.3% | 0.2010 | 0.1958 | 102.7% |

The final server delivered **2.20×** its baseline throughput. Its p95 fell **55.2%**. P50 was 0.0928 vs 0.0832 ms and p99 was 0.3110 vs 0.3000 ms. Process medians ranged from 67,839 to 74,810 requests/s for Voyd and 74,783 to 80,815 for JS.

Each round runs Voyd then JS, followed by JS then Voyd, in fresh processes. The five revisions use 3, 7, 9, 9 and 15 rounds respectively. The intermediate rows show why the work continued after the first qualifying measurement. Revoking grants during upload and cancelling a child during its join exposed behavioral differences. The scheduling fix restored the baseline order but fell to 89.6% in one order. The final build retains both corrections.

The target applies to medians. Both criteria held in 14 of 15 rounds when combining the two orders, and in 20 of 30 individual pairs. Relative throughput by round ranged from 89.8% to 96.2%.

Resampling the 15 full rounds with replacement 10,000 times gives a central 95% range of 91.2%–93.5% for relative throughput and 98.8%–107.1% for relative p95. This describes the variability of these rounds on one host. It cannot account for other machines, workloads or changes in system load.

Median throughput in the first timed batch was 67,884 vs 73,759, rising to 75,434 vs 83,043 in the fifth. Both applications continued warming. The ratio by batch ranged from 90.4% to 93.2%. See [per-process results](mixed-http.csv) and [all batches in the primary comparison](mixed-batches.csv).

## What the comparison exercises

The [Voyd server](../voyd/requests.voyd), [JavaScript server](../javascript/requests.mjs), [account provider](../requests/customers.mjs) and [grants](../requests/start.mjs) are unchanged. Both use Node v26.15.1, V8 14.6.202.34-node.59, on Bunny, Apple M5 Ultra, Darwin 27.3.0 arm64. Each server has one application thread. Neither server runs with profilers enabled during timing. Four client workers share eight persistent HTTP/1.1 connections, with one request outstanding per connection. A separate worker serves upstream account requests. The file workload uses a preopened file and warm page cache.

Each set of 20 requests includes five local GETs, three synchronous lookups, two file reads, two upstream GETs, two small JSON POSTs, three carts and three checkouts with an upstream read. Both applications compute a receipt from a 512-product catalog and 12 lines. All pricing, inventory, validation of business rules and catalog access for Voyd run in Wasm. [The client](../runner/client.mjs) prepares requests before timing and verifies results after each batch with an [independent oracle](../requests/cases.mjs).

Each standard mixed process passed 42 preflights, 24,000 warmups and five timed batches of 24,000. The harness checked status, JSON content type and every decoded response. It also checked **21,602 memory lookups, 14,402 file reads and 36,008 upstream reads** per process. The primary comparison verified **8,642,520 responses** across 60 processes. Timing spans first client start through final body arrival. Each process contributes its median batch rate and, independently, its median batch p95. Reported p95 is the median of these per-process p95s.

## Isolated endpoints and concurrency

These runs use the final build. Each endpoint ran for three rounds with eight connections and no added delay. The final two rows return to the mixed traffic distribution.

| Case | Voyd req/s | Node JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms | p95 ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local GET | 120,513 | 123,736 | 97.4% | 0.1471 | 0.1455 | 101.1% |
| Synchronous effect | 112,246 | 121,012 | 92.8% | 0.1490 | 0.1471 | 101.3% |
| File read | 77,907 | 79,357 | 98.2% | 0.1858 | 0.1822 | 102.0% |
| Upstream GET | 49,219 | 55,470 | 88.7% | 0.2310 | 0.2287 | 101.0% |
| Two-integer POST | 107,701 | 104,466 | 103.1% | 0.1465 | 0.1613 | 90.8% |
| 12-line cart | 100,791 | 100,640 | 100.2% | 0.1207 | 0.1535 | 78.6% |
| Cart and upstream lookup | 43,921 | 48,503 | 90.6% | 0.2352 | 0.2307 | 102.0% |
| Mixed, 32 connections | 73,925 | 79,268 | 93.3% | 0.8194 | 0.7929 | 103.3% |
| Mixed, 8 connections, 2 ms upstream | 10,213 | 10,481 | 97.4% | 2.8270 | 2.7382 | 103.2% |

The largest gap was the upstream GET (88.7% of JS throughput). The flat and nested POST results are close enough to JS that a lead on either one may reflect sampling variation. All 12,096,504 responses in the isolated runs passed verification.

At 32 connections, the three-round comparison reached 93.0% and 93.9% of JS throughput by order. Queueing raised p95 on both servers. The last row adds a timer inside the upstream service, which affects one quarter of requests. It uses one round and is illustrative. Waiting for a dependency can hide CPU costs. None of these tests include TLS, cold storage, a database or multiple application workers. The JS handlers validate the measured contract. The SDK additionally enforces duplicate JSON key rejection, request grants and cancellation.

### Sensitivity to JSON format

The compiler specializes the data shape. In the SDK, one exact spelling of the declared integer and Boolean fields can be read directly. Valid differences such as whitespace, field order, escapes and exponents still use `JSON.parse`, followed by the prepared field checks. In these three-round sensitivity tests, **only the client's precomputed wire format changes**. Compact repeats the primary experiment. Reordered reverses field order in the request and in each line item without changing the byte count. Pretty uses two spaces of indentation. A typical 333-byte cart grows to about 661 bytes.

| Case | Voyd req/s | Node JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms | p95 ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| compact | 70,802 | 79,685 | 88.9% | 0.2092 | 0.1888 | 110.8% |
| reordered | 69,363 | 77,322 | 89.7% | 0.2088 | 0.2001 | 104.3% |
| pretty | 71,192 | 77,831 | 91.5% | 0.2018 | 0.1913 | 105.4% |

In the reordered runs, throughput ratios by order were 88.9% and 91.3%. With indentation they were 91.8% and 91.3%. Both alternative formats exercise the platform parser. These ratios cover the whole mix, where 40% of requests have a body. The comparison cannot isolate the cost of a parser from the rest of the workload.

The independent three-round repeat of **the same compact inputs** missed both thresholds. Its JS median rose 2.3% while the Voyd median fell 1.7% from the main run. The change in the throughput ratio between repetitions exceeds the spread across formats. The following table pools all 18 standard rounds of the final application at eight connections with no timer and compact inputs. Both orders still clear both thresholds.

| Case | Voyd req/s | Node JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms | p95 ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| All 18 rounds | 71,763 | 78,069 | 91.9% | 0.2034 | 0.1940 | 104.8% |
| Voyd first | 71,742 | 77,861 | 92.1% | 0.2051 | 0.1911 | 107.4% |
| JavaScript first | 71,843 | 78,219 | 91.8% | 0.2016 | 0.1951 | 103.3% |

Across these 18 rounds, 15 met both criteria when combining the orders. The central 95% resampling range is 90.5%–93.1% for throughput and 100.0%–107.9% for p95. The per-order uncertainty is higher. A short run can miss the target even on this host.

### Longer warmup

Both servers got faster across the standard five batches. To check the result once they had processed more requests, `--steady` increases warmup to 120,000 and measures 15 batches of 24,000 at the same concurrency. Each configuration ran for three rounds. All 11,521,008 responses passed verification. The [batch data](mixed-batches.csv) include every warmup and measured batch in these two comparisons and the primary 15-round run.

| Case | Voyd req/s | Node JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms | p95 ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Compact | 75,972 | 83,520 | 91.0% | 0.1859 | 0.1700 | 109.4% |
| Compact, Voyd first | 75,558 | 83,335 | 90.7% | 0.1878 | 0.1703 | 110.3% |
| Compact, JavaScript first | 76,557 | 83,706 | 91.5% | 0.1846 | 0.1696 | 108.8% |
| Reordered | 73,904 | 83,850 | 88.1% | 0.1923 | 0.1698 | 113.2% |
| Reordered, Voyd first | 74,059 | 83,845 | 88.3% | 0.1920 | 0.1702 | 112.8% |
| Reordered, JavaScript first | 73,680 | 83,920 | 87.8% | 0.1934 | 0.1693 | 114.2% |

The longer compact run retained 91.0% of JS throughput. Its p95 was 9.4% higher overall and 10.3% higher with Voyd first, just beyond the primary latency target. The reordered run fell short on both metrics. These are sensitivity checks. The first table and the pooled comparison above use only the original benchmark protocol.

An isolated experiment prepared a second reader using the field order of a validated request. With 120,000 warmups and nine timed batches, it improved reordered throughput in six of six paired trials. Median throughput rose from 73,833 to 75,056 requests/s (+1.7%). Four compact pairs went from 76,106 to 75,898 (−0.3%). That gain still leaves little margin and makes the first observed request influence future performance. The shipped reader keeps its state independent of prior inputs.

## What changed

1. **Typed arguments and results across suspension.** The compiler can emit an [optional entry](../../../docs/architecture/wasm-abi.md#resumable-request-callbacks) that constructs typed arguments in Wasm and a projection for the final answer. This works for closures with captured values and for handlers that call effects. Only a proven closed callback can skip task creation. The continuation backend owns the transfer to suspending code.
2. **Nested JSON conversion.** A prepared reader binds required fields to slots once. Row writers fill a fresh WasmGC vector per request. No live request shares argument storage with another. A shape or spelling that misses the prepared reader can still use the general decoder, with the original validation errors and without re-reading the network stream. A handler is never retried after invocation.
3. **Request lifetime and cancellation.** Request roots share the group's cancellation boundary. Child tracking, platform signals and wait subscriptions are created as needed. Independent cancellation, child joins and one-shot delivery still use the regular scheduler. The listener tracks overlapping requests on the same socket and uses the general path for pipelining.
4. **Effect dispatch.** The host binds primitive readers per instance and calls fixed Wasm outcome accessors directly. Each operation resolves its current grants, validates the reply and consumes or cancels its own continuation. The [decision record](../../../docs/architecture/decisions/optimization.md#resumable-callbacks) covers alternatives and the ordering regressions found during development.

### Where the savings came from

These are separate instrumented runs of the original mix. Each row reports the median of three server processes, with the min–max range for main-thread CPU. Each process averages four batches of 24,000 measured requests after warmup. The first nine revisions ran in ascending, descending and interleaved order in the same isolated checkout. The last two corrections ran separately. JavaScript controls were collected for the final three revisions. The table shows the last control. The [counter readings](mixed-profile.csv) include all three controls and each individual observation.

| Change (cumulative) | Revision | Main thread µs | Range µs | V8 B/req | GC |
| --- | --- | ---: | ---: | ---: | ---: |
| Baseline | `0c544d3a` | 30.85 | 30.82–30.96 | 54,029 | 2.52% |
| Resumable scalar input and result projection | `3f64a8f4` | 28.21 | 28.18–28.46 | 47,091 | 2.56% |
| Typed body and row construction | `612f31d8` | 19.70 | 19.59–19.77 | 24,307 | 2.48% |
| Shared cancellation and lazy task state | `430222e8` | 16.14 | 15.82–16.27 | 18,766 | 0.64% |
| Single match and bounded body collection | `b3e9eb60` | 14.95 | 14.85–15.11 | 15,640 | 0.58% |
| Scalar operation arguments and continuation delivery | `c9814c9f` | 14.71 | 14.67–15.03 | 14,511 | 0.54% |
| Compact body recognizer | `cd8f9026` | 14.52 | 14.28–14.73 | 14,240 | 0.56% |
| Fixed outcome calls and per-socket bookkeeping | `d4c00db1` | 14.14 | 14.01–14.15 | 14,072 | 0.55% |
| Grant revocation and forwarding compatibility | `d81237b5` | 14.18 | 14.03–14.20 | 14,099 | 0.56% |
| Task join and host reply ordering | `b7e6c9c7` | 14.29 | 14.08–14.46 | 14,413 | 0.55% |
| Response delivery and private root cleanup | `d5fe8f34` | 14.58 | 14.21–14.78 | 14,698 | 0.56% |
| JavaScript control | `d5fe8f34` | 13.00 | 12.91–13.81 | 10,510 | 1.14% |

Across builds, main-thread CPU fell **52.7%** and V8 allocation fell **72.8%**. The largest steps were nested body conversion (8.51 µs and about 22.8 kB saved per request), then sharing the request lifetime (3.56 µs and about 5.5 kB). Several later changes are within the variability of adjacent measurements, including the final response changes. The last build actually allocated slightly more than its predecessor. Treat the sequence as evidence for which costs matter. It cannot isolate every change or establish that the last change alone increased throughput.

## Remaining costs

These counters come from independent server processes on the same build. Each row averages the first four post-warmup batches, 96,000 requests. CPU is the server main thread in µs per request. Process CPU including helper threads is available in the [counter data](mixed-profile.csv). Allocation uses V8 heap bytes allocated per request. Retained memory, off-heap buffers and the upstream worker are outside that measure. GC is observed duration divided by elapsed time. Short GC or CPU differences fluctuate.

| Case | Voyd µs | JS µs | Voyd bytes | JS bytes | Voyd GC | JS GC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| local | 8.66 | 8.31 | 5,845 | 5,133 | 0.40% | 1.33% |
| effect | 8.92 | 8.40 | 10,526 | 4,756 | 1.02% | 1.31% |
| file | 13.40 | 12.77 | 16,659 | 7,535 | 0.64% | 1.01% |
| upstream | 20.34 | 18.25 | 24,285 | 14,420 | 0.61% | 0.81% |
| json | 9.56 | 9.49 | 10,354 | 11,622 | 0.59% | 1.96% |
| cart | 10.26 | 10.32 | 12,213 | 13,241 | 0.60% | 1.98% |
| checkout | 22.95 | 21.26 | 28,931 | 22,196 | 0.59% | 0.81% |
| mixed | 14.44 | 13.25 | 14,649 | 10,545 | 0.57% | 1.11% |

- The independent mixed profile shows **9.0% more main-thread CPU and 38.9% more V8 allocation** than JS. Both kinds of plain POST use about the same CPU as JS and fewer heap bytes. The largest remaining gaps in allocated bytes occur on routes that initiate I/O. Synchronous effects also allocate more than twice as much as the corresponding JS lookup.
- In [separate CPU and heap samples](mixed-samples.csv), Node HTTP and streams account for 61.5% of Voyd’s 4,306 active CPU samples, against 70.9% of 3,626 for JS. Other Voyd shares include routing and HTTP conversion 4.4%, JSON input 4.1%, Wasm 3.7%, wrappers 1.2%, effects and resumption 2.7%, cancellation 1.1% and tasks 1.0%. DTOs and the bridge together account for 0.3%. The profiler used a requested CPU interval of 200 µs and sampled allocations every 16 KiB on average, including collected objects. [Grouping](../profile/samples.mjs) assigns unclassified helpers to the nearest classified frame. The fractions identify promising areas to study. Inlining and native activity limit precision.
- The [general-path control](../profile/general.mjs) runs the optimized local handler with preparation disabled. It used 19.35 µs and 36,013 B per request versus 8.66 µs and 5,845 B on the prepared path. This checks the combined costs of the full request scope, callback and data conversion for that GET. Other shapes will have different costs.
- The next useful experiments are extending the prepared path to common optional fields and strings, and reducing short-lived promises and control allocations across actual host waits. Preserve full UTF-8 validation, custom DTOs, exact errors and one-shot cancellation. A change to the continuation backend alone is unlikely to erase this gap. These profiles do not predict its benefit for deeply nested handlers.

## Size of the mixed service

All counts are bytes. Application means the complete Wasm module or JS file. The launcher includes runtime and adapter code. Package is their sum, with gzip applied per file. The packages exclude Node, the compiler, client workers and the upstream service. JavaScript optimization here is minification. Both variants of each application ran on the same Node version.

| Version | Application | Application gzip | Launcher | Package | Package gzip |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline Voyd, default | 90,344 | 19,188 | 62,233 | 152,577 | 42,013 |
| Baseline Voyd, optimized | 83,937 | 16,426 | 62,233 | 146,170 | 39,251 |
| Final Voyd, default | 90,344 | 19,188 | 72,726 | 163,070 | 45,380 |
| Final Voyd, optimized | 85,557 | 16,915 | 72,726 | 158,283 | 43,107 |
| JavaScript, default | 4,459 | 1,696 | 1,248 | 5,707 | 2,423 |
| JavaScript, optimized | 2,299 | 1,278 | 1,248 | 3,547 | 2,005 |

Optimization makes the final Wasm module 5.3% smaller than the default build. Relative to the optimized baseline, the module grew by 1,620 B and the bundled Node launcher by 10,493 B. The optimized module contains 60,132 B of ABI metadata and 3,232 B of source map payload. Builds used the same checkout path because absolute source locations affect these counts.

Every mixed artifact passed 1,242 checks. [Verified artifact sizes](mixed-sizes.csv) also include the original GET server and raytracer. The [six-language comparison](request-performance.md#output-sizes) is separate and predates this work.

## Verification and reproduction

Use Node 26 and npm workspaces. Run comparisons one at a time on an idle machine. Keep the build paths identical when comparing module sizes. These commands write full results to separate directories. The default clients, concurrency and sample counts are part of the primary protocol. The longer run requires the driver change in `c3c21b2b`. All production code is identical to `d5fe8f34`.

```sh
npm ci --no-audit --no-fund
out=apps/benchmarks/out/mixed
npm run bench -- --workload requests --cases mixed --rounds 15 --out "$out/main"
npm run bench -- --workload requests --cases mixed --steady --rounds 3 --out "$out/steady"
npm run bench -- --workload requests --cases mixed --steady --json-format reordered --rounds 3 --out "$out/steady-reordered"
npm run bench -- --workload requests --cases local,effect,file,upstream,json,cart,checkout --rounds 3 --out "$out/endpoints"
npm run bench -- --workload requests --cases mixed --concurrency 32 --rounds 3 --out "$out/concurrent"
npm run bench -- --workload requests --cases mixed --upstream-ms 2 --out "$out/wait"
for format in reordered pretty compact
do
  npm run bench -- --workload requests --cases mixed --json-format "$format" --rounds 3 --out "$out/$format"
done
npm run bench -- --workload requests --cases mixed --observe full --out "$out/observed"
npm run bench -- --workload requests --cases local,effect,file,upstream,json,cart,checkout --observe counters --out "$out/counters"
npm run bench -- --workload sizes --languages voyd,javascript --out "$out/sizes"
```

Use `--cases mixed --observe counters` at each revision to reproduce the CPU and allocation sequence. Add `--languages voyd` on the first eight revisions. Instrumented measurements stay separate from throughput. For the order rows, group `results.json` processes by `order` and `name` before taking the medians of `requestsPerSecond` and `p95Ms` separately. To reproduce resampling, draw a full set of round indices for each replicate. Start with state 2327, advance it once per draw using `(Math.imul(state, 1664525) + 1013904223) >>> 0`, then take `Math.floor(state * rounds / 2**32)` as the zero-based index. Retain all four processes of every sampled round, including repetitions. Divide the Voyd median by the JS median for each metric. Sort the 10,000 ratios and select ranks 250 and 9,750.

Correctness is independent of timing. The [web integration suite](../../../tests/integration/src/web.test.ts) covers typed input, body limits, duplicate keys, UTF-8 split across chunks, pipelining, suspended work, child failure, grant revocation, disconnect and shutdown. The [runtime integration suite](../../../tests/integration/src/runtime.test.ts) includes child cancellation during a join and queued host replies. The [host tests](../../../packages/js-host/src/__tests__/runtime.test.ts) cover concurrent cancellation boundaries and typed row checks. The [compiler tests](https://github.com/voyd-lang/voyd/blob/1d82f5bba726bbbd5b9953517f7fce69a90fa343/packages/compiler/src/codegen/__tests__/emit.test.ts) check optional ABI metadata and exported transfers. No throughput threshold runs in CI.

Additional local checks compared optimized and default builds on 2,004 HTTP inputs, including numeric boundaries, malformed bodies, escaped keys, overlapping requests and deliberate overflow panics. Status, media type, response text and aggregate request stats matched. A separate probe of 79,455 generated or mutated JSON texts found no discrepancy between the 27,298 accepted by the compact reader and the platform parser plus typed checks.

A loopback stress probe held 96 requests at an operation in each of four configurations (default and optimized builds, with and without an explicit revocable grant). In each run, 32 finished normally, 32 disconnected and 32 were interrupted by shutdown or revocation. The host rejected late continuations and ignored late promise rejections. The independent GET comparison against the [scalar prototype](release-performance.md) also passed in both orders. The public server reached 119,660 vs 116,972 requests/s with Voyd first and 118,084 vs 118,972 in reverse.

`npm run check`, `npm run build`, `npm run test:uncached`, `npm test`, `npm run test:acceptance:measure`, `npm run test:perf`, `npm run test:distributions` and `npm run test:browser` passed. The [Binaryen growth check](../../../tests/performance/README.md) validated and resumed ten modules across eight heap resizes. `npm run test:portable` passed 263 cases per build mode on Wasmtime, plus native adapter, resumption, cancellation and panic isolation with stack switching and Wasm exceptions disabled.

The global `voyd` and `vt` commands on Bunny were refreshed with Node 26 pinned. Outside the checkout, both builds of the [example server](../../../packages/web/README.md#typed-json-across-a-suspension) emitted valid Wasm and passed the total calculation, duplicate-key rejection, OpenAPI and 48 simultaneous requests.
