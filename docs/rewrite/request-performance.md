# Effectful HTTP, raytracing and artifact sizes on Bunny

> This is the initial measurement. The [mixed HTTP follow-up](mixed-performance.md) measures the four optimizations below using the same server and client. The six-language results here remain a separate comparison.

**The fast GET result generalizes poorly to handlers that take a body or perform an effect.** On the same Node runtime, the optimized Voyd server handled 93% of JavaScript throughput on the local GET, 42% on the traffic mix and 24% on a nested JSON cart. The biggest opportunities are in how the host constructs requests, converts typed values and manages cancellation. Long waits can hide these costs.

The [longer rendering comparison](#longer-renderer-warmup) puts Voyd at **120 frames/s**, about twice the JS rate and 12% below warmed Java in frames per second. [Optimized Voyd modules](#output-sizes) range from 35 to 79 KiB. With their Node launchers the corresponding packages range from 36 to 140 KiB.

## HTTP with a customer lookup

These are the [Voyd routes](../../apps/benchmarks/voyd/requests.voyd) and the [Node handlers](../../apps/benchmarks/javascript/requests.mjs). Both use a 512-product catalog, price 12 lines with inventory limits, apply a customer discount, compute tax and shipping, and return the same seven integers. All application arithmetic and catalog access for Voyd run in Wasm. The comparison uses the public SDK with `optimize: true` and ordinary Node HTTP with JavaScript on the same Node and V8 build.

| Request | Voyd req/s | JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local GET, computed discount | 116,080 | 124,286 | 93.4% | 0.1499 | 0.1422 |
| GET, synchronous customer effect | 47,799 | 124,489 | 38.4% | 0.2766 | 0.1415 |
| GET, async file | 36,597 | 80,122 | 45.7% | 0.2895 | 0.1796 |
| GET, upstream HTTP | 27,050 | 55,711 | 48.6% | 0.3885 | 0.2243 |
| POST two integers | 45,799 | 105,780 | 43.3% | 0.2861 | 0.1438 |
| POST cart with 12 records | 24,590 | 102,452 | 24.0% | 0.5453 | 0.1329 |
| POST same cart + upstream HTTP | 17,405 | 48,348 | 36.0% | 0.6279 | 0.2322 |
| **Mixed** | **32,561** | **76,860** | **42.4%** | **0.4517** | **0.2030** |

Four client workers drive eight persistent connections in total. These are closed-loop requests without pipelining. Each endpoint runs in its own process, with 24,000 warmup requests and five measured batches of 24,000. A round runs Voyd, JS, JS, Voyd on each case. The table shows the median of four process medians from two rounds. Each process reports median batch throughput and median batch p95 independently. P95 covers a complete client round trip. It is sensitive to queueing and is not a server CPU measurement. Mixed throughput ranged from 32,415–32,700 for Voyd and 76,142–77,469 for JS. See [per-process evidence](request-http.csv).

The harness verified all 9,216,672 responses across the 64 processes, including warmups and preflights. It checks status, JSON media type, decoded response and completed lookup counts. In each mixed run the counts were 21,602 memory lookups, 14,402 file reads and 36,008 upstream reads. A separate oracle computes expected results. Every 20 mixed requests include five local, three synchronous effect, two file, two upstream, two flat POST, three cart and three checkout requests.

- The GETs and flat POST generate the same basket. Flat JSON is 23–26 bytes. Detailed POSTs send the same independently varied lines to cart and checkout, about 333 bytes of JSON. POSTs use valid UTF-8 in timed runs. Preflights also exercise malformed JSON, incorrect media type, domain limits and invalid lines.
- The same [host adapter](../../apps/benchmarks/requests/customers.mjs) reads a 4,096-entry memory table, awaits a positional one-byte read on a preopened file, or awaits a JSON response from a separate loopback worker with keep-alive. File data are warm in the OS page cache. These model asynchronous completion and small service calls. Database queries, cold storage, TLS, retries and slow clients are outside the comparison.
- The SDK handles request scopes, signals, typed record conversion, duplicate JSON key detection and general route semantics. JS validates integer shapes, field counts, body size, UTF-8 and business rules, but uses a fixed route pattern and standard `JSON.parse` duplicate-key behavior. Both implement the measured contract. The Node comparison does not price every guarantee of the SDK.

## When waiting changes the result

Checkout always posts a 12-line cart and performs one HTTP lookup. The timer is added **inside the upstream service**, after the lookup. It does not pace the client. The delay is a requested timer interval, not a guaranteed wall time. Each extra configuration uses one forward/reverse pair.

| Connections | Added wait | Voyd req/s | JS req/s | Voyd / JS | Voyd p95 ms | JS p95 ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 8 | none | 17,405 | 48,348 | 36.0% | 0.6279 | 0.2322 |
| 32 | none | 17,305 | 50,503 | 34.3% | 2.5421 | 0.8790 |
| 8 | 2 ms | 2,601 | 2,935 | 88.6% | 3.9359 | 3.5834 |
| 32 | 2 ms | 9,925 | 9,685 | 102.5% | 4.2510 | 4.1689 |

With no timer, raising concurrency to 32 mostly increased queueing. Mixed traffic at 32 connections reached 32,398 req/s for Voyd and 78,940 for JS (41.0%). P95 rose to 1.8546 and 0.8058 ms respectively. With the timer, both applications can overlap much of the wait across requests. At 32 connections both delivered about 9,800 req/s with similar p95. Given timer granularity and two processes per language, the small reversal is weak evidence for a ranking. These results show when a service can have similar end-to-end latency despite different CPU costs. An increase in available concurrency or a faster dependency can expose the CPU limit again.

## Where time and allocation go

The following runs have independent instrumentation and no added upstream delay. CPU is main-thread microseconds per request. The allocation column counts V8 heap bytes allocated per request, in KiB. It excludes off-heap buffers and says nothing about retained memory. The account worker and client run outside the measured server process.

| Case | Voyd µs | JS µs | Voyd KiB | JS KiB | Voyd GC % | JS GC % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| local | 8.77 | 8.23 | 5.12 | 4.80 | 0.60 | 1.37 |
| effect | 20.86 | 8.40 | 42.65 | 4.99 | 3.60 | 1.39 |
| file | 27.41 | 13.11 | 48.58 | 7.44 | 3.96 | 1.03 |
| upstream | 36.84 | 18.45 | 55.36 | 14.13 | 2.84 | 0.82 |
| json | 22.15 | 9.86 | 43.25 | 11.22 | 3.52 | 1.93 |
| cart | 40.91 | 10.31 | 92.65 | 12.87 | 2.61 | 2.00 |
| checkout | 58.30 | 21.31 | 108.08 | 21.99 | 2.55 | 0.83 |
| mixed | 30.82 | 13.22 | 52.76 | 10.27 | 2.59 | 1.14 |

The [counter data](request-profile.csv) include process CPU as well. See the [sample breakdown](request-samples.csv) for individual categories. Each counter row averages four 24,000-request batches after warmup. GC is total recorded GC duration divided by measured wall time. Separate V8 inspector runs sample CPU at a requested 200 µs interval and heap allocations at 16 KiB intervals including collected objects. [Sample grouping](../../apps/benchmarks/profile/samples.mjs) assigns exclusive weight to the closest classified frame. CPU shares exclude idle samples. Inspector overhead, JIT inlining and native frames limit precision. Allocation sampling estimates can differ from counter totals. Use these samples to prioritize experiments. Adding the shares together cannot predict a speedup.

### Optimization priorities

1. **Keep typed entry and exit on the general path.** An isolated [control](../../apps/benchmarks/profile/general.mjs) forces the identical optimized local handler through a normal request task. Main-thread CPU rose from 8.77 to 20.02 µs and allocation from 5,242 to 40,044 B. The actual synchronous effect took 20.86 µs and 43,678 B. Most of the gap is reproduced without an effect. The remaining 0.84 µs difference includes the different route, lookup and callback. It cannot isolate continuation dispatch. Preserve suspension and cancellation while passing scalar inputs and results directly when their shapes are known. The [current router](../../packages/sdk/src/web/router.ts) restricts immediate callbacks to GET. For a body, let the host await the read before entering a closed callback.
2. **Specialize nested input conversion.** Moving from a flat POST to a 12-line cart costs another 18.76 µs for Voyd and 0.45 µs for JS. Both the data and the pricing loop change. Sampled Voyd allocations per request for typed conversion rose from 10.5 to 39.5 kB, the bridge from 2.5 to 11.7 kB, and body reading and parsing from 5.2 to 16.5 kB. In checkout, typed conversion, bridging, record construction and branding together accounted for 30.1% of active CPU samples. Test a prepared decoder that constructs a typed array of records in bulk, avoids repeated field-name resolution and builds error paths on failure. Keep exact input validation, custom conversions and duplicate-key rejection. Profile the SDK's second JSON scan independently before changing it.
3. **Reduce per-request cancellation setup.** Abort-controller and DOMException frames accounted for 12.8% of synchronous effect CPU samples and 10.0% of mixed samples. The general control allocated about 7.1 kB per request here and another 4.1 kB in task code. Investigate lazy signal composition and simpler child scopes while testing disconnects, inherited cancellation, deadlines and cleanup. This workload never intentionally cancels a request.
4. **Recheck suspension costs after reducing conversion and task overhead.** Effect and resumption frames contributed 2.0% of file and 1.8% of checkout CPU samples. Some costs fall under bridge, microtasks and other runtime frames. Wasm itself accounted for 2.8% on mixed traffic, with another 3.7% in wrappers. GC took 2.6% of mixed wall time. These data favor addressing the host path before changing the continuation backend or further tuning the arithmetic.

For scale, at fixed CPU capacity, reaching 90% of JS mixed throughput would take about 69,200 requests/s, or roughly 14.5 µs of main-thread CPU per request instead of 30.8. Even saving the full 11.25 µs local control difference on every nonlocal request would save only about 8.4 µs averaged over the mix. This is an illustrative budget assuming one saturated core and unchanged workload composition. The control difference already includes conversion and cancellation, so counting those gains again would overstate the opportunity. Matching JS on these CPU-bound cases needs substantial work across both request setup and nested data handling.

## Six-language timing results

The original shopping service is an independent workload with fixed product and quote GETs. It uses a different route mix and a different Node parser from the extended service. The two HTTP columns and two frame columns are measured in the original order and its reverse. For each language both runs passed 144,007 HTTP checks and 22 frame hashes per run, including warmups. See [original protocol samples](application-timings.csv).

| Language | HTTP req/s | Reverse req/s | p95 ms | Reverse p95 ms | ms/frame | Reverse ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 110,463 | 121,866 | 0.1518 | 0.1472 | 8.342 | 8.338 |
| JavaScript | 118,373 | 128,812 | 0.1498 | 0.1437 | 17.940 | 17.861 |
| Rust | 137,046 | 133,270 | 0.1082 | 0.1086 | 4.825 | 4.825 |
| Swift | 105,427 | 107,374 | 0.1321 | 0.1123 | 6.750 | 6.731 |
| Java | 78,637 | 78,875 | 0.1350 | 0.1368 | 12.433 | 12.462 |
| Go | 113,313 | 111,190 | 0.1518 | 0.1542 | 5.292 | 5.283 |

### Longer renderer warmup

The original test measures 12 frames after ten warmups. In both runs Java dropped from roughly 12.5 ms to 7.2 ms near the end, consistent with late JIT compilation. To compare sustained rendering, both runs were repeated with **60 warmups and 60 measured frames for every language**. The [longer samples](ray-steady.csv) include all warmups and timed frames. Frame times are process medians. Frames per second use the reciprocal of the mean of the two medians.

| Language | Forward ms/frame | Reverse ms/frame | Frames/s |
| --- | ---: | ---: | ---: |
| Rust | 4.779 | 4.791 | 209.0 |
| Go | 5.261 | 5.240 | 190.5 |
| Swift | 6.712 | 6.702 | 149.1 |
| Java | 7.307 | 7.337 | 136.6 |
| Voyd | 8.318 | 8.300 | 120.3 |
| JavaScript | 16.821 | 17.082 | 59.0 |

Voyd rendered about 2.04 times as many frames per second as JS. It took about 13% longer per frame than warmed Java, 24% longer than Swift, 58% longer than Go and 74% longer than Rust. Java's measured ten-frame block medians ranged from 7.29 to 7.34 ms across both runs. Voyd ranged from 8.29 to 8.34 ms. The longer runs are the better guide for sustained rendering.

All frames use a single rendering thread, 320×180 pixels, two alternating cameras, 2×2 sampling, shadows and up to two reflections. Hash checks cover the raw RGB bytes of every frame. The timer includes the fresh output buffer and all pixel computation. It excludes startup, compilation before rendering, extracting bytes from Wasm, hashing and writing images. JS runs entirely in JavaScript. The renderer has no Wasm imports.

## Output sizes

Each workload now has its own launch target. In particular, neither SwiftNIO nor the HTTP server is bundled into the Swift renderer. These are **file sizes** in KiB, using 1,024 bytes per KiB. Each pair is built and exercised using the quick protocol. Both cameras are checked for every renderer. Both extended services pass the complete mixed checks. [Exact bytes](application-sizes.csv) include uncompressed and gzip level 9 sizes, with files compressed separately.

Base is the development or source variant. Opt is the release or distribution variant. The percentage compares the two uncompressed application files.

### Original HTTP server

| Language | App base | App opt | Change | Opt gzip | Package base | Package opt | Package opt gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 45.04 | 42.02 | -6.7% | 11.33 | 104.53 | 101.51 | 33.11 |
| JavaScript | 2.13 | 1.14 | -46.5% | 0.73 | 2.19 | 1.20 | 0.81 |
| Java | 8.00 | 6.64 | -17.1% | 3.00 | 8.00 | 6.64 | 3.00 |
| Swift | 6,052.39 | 3,639.12 | -39.9% | 1,280.74 | 6,052.39 | 3,639.12 | 1,280.74 |
| Go | 7,506.99 | 6,120.97 | -18.5% | 2,593.04 | 7,506.99 | 6,120.97 | 2,593.04 |
| Rust | 2,719.33 | 1,179.27 | -56.6% | 514.87 | 2,719.33 | 1,179.27 | 514.87 |

### Raytracer

| Language | App base | App opt | Change | Opt gzip | Package base | Package opt | Package opt gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 38.82 | 35.05 | -9.7% | 9.21 | 39.34 | 35.57 | 9.56 |
| JavaScript | 3.58 | 1.76 | -51.0% | 0.90 | 3.91 | 2.09 | 1.14 |
| Java | 7.61 | 5.75 | -24.4% | 3.03 | 7.61 | 5.75 | 3.03 |
| Swift | 72.77 | 53.83 | -26.0% | 10.75 | 72.77 | 53.83 | 10.75 |
| Go | 1,616.69 | 1,550.69 | -4.1% | 688.24 | 1,616.69 | 1,550.69 | 688.24 |
| Rust | 384.92 | 368.34 | -4.3% | 172.54 | 384.92 | 368.34 | 172.54 |

### Extended HTTP service

| Language | App base | App opt | Change | Opt gzip | Package base | Package opt | Package opt gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 85.20 | 78.95 | -7.3% | 15.98 | 145.98 | 139.72 | 38.27 |
| JavaScript | 4.35 | 2.25 | -48.4% | 1.25 | 5.57 | 3.46 | 1.96 |

- **Application** is a complete Wasm module with ABI metadata, the JavaScript application ES module, an uncompressed executable JAR or a stripped native executable. **Package** adds the minified launcher and runtime JS needed to run each Node application. The JS and Voyd launchers are minified in both modes. The package includes the account adapter on the extended service. For Java and native code, the application file is the package.
- Both Node targets require Node. Voyd uses the [SDK listener with a precompiled module](../../apps/benchmarks/sizes/web.mjs) and the actual JS host, without shipping the compiler. This is a measured benchmark loader, separate from the SDK used in timed runs. The renderer uses a small standalone harness. Java still needs the JVM and its standard library. Swift uses system dynamic libraries. Statically linked libraries and embedded runtimes such as Go's count toward binary size. Installed engines, shared libraries, compiler caches, test drivers, the account file and external service do not count. These figures cannot predict process RSS, cold startup, or container size.
- Voyd toggles SDK `optimize`. JS compares original source against esbuild minification for Node 26. Timing uses the original JS. Java switches `javac -g` to `-g:none` in a stored JAR. These JS and Java differences measure distribution choices. V8 and HotSpot perform their own JIT optimization at runtime.
- Rust uses Cargo dev and release with symbol stripping in both. SwiftPM uses debug and release with `strip -S -x` and ad hoc signing on this machine. Go uses `-trimpath -ldflags="-s -w"` in both, adding `-gcflags="all=-N -l"` to disable optimization and inlining. Development configurations can change assertions and safety checks too. These are normal build profiles, not size-tuned builds or equivalent optimization levels across toolchains.

### Why the Wasm savings are modest

The release pipeline reduced whole-module size by 6.7% on the original server, 7.3% on the extended app and 9.7% on the renderer. Most of each module is metadata. Values below are payload bytes read with `WebAssembly.Module.customSections`. Other bytes include the Wasm instructions, data, types, section headers and remaining module contents.

| Optimized module | Whole file B | `voyd.2` ABI B | Source map B | Other bytes |
| --- | ---: | ---: | ---: | ---: |
| Server | 43,032 | 26,699 | 1,729 | 14,604 |
| Extended | 80,842 | 56,611 | 3,374 | 20,857 |
| Renderer | 35,893 | 21,783 | 3,562 | 10,548 |

The renderer's ABI payload alone accounts for 61% of the module and is identical in size in both builds. The remaining bytes after subtracting both payloads fell from 13,215 to 10,548. The ABI describes call sites, types, strings and functions used by the runtime. Compact encoding and deduplication of site metadata are worth evaluating if download size is important. Removing the ABI would break normal host loading. No metadata was removed for this comparison. Embedded filenames and toolchain versions can change exact byte counts.

## Reproduce

Use the [toolchain setup](../../apps/benchmarks/README.md#run) on an idle machine. Run these sequentially from the repository root. The requests comparison and reported profiles used `8c883475`. The separate executable builds and measurements used `7995e1bd`. The longer renderer runs used `537b331f`. All use the same compiler and runtime as `77351d77`. The later benchmark refactor shares the request boot code with the size checks. A counter-only recheck on the final harness reproduced the general control at 20.02 µs and cart at 40.85 µs.

```sh
npm ci
out=apps/benchmarks/out
npm run bench -- --workload requests --rounds 2 --out "$out/requests/paired"
npm run bench -- --workload requests --observe full --out "$out/requests/profile"
npm run bench -- --workload requests --cases checkout,mixed --concurrency 32 --out "$out/requests/c32"
npm run bench -- --workload requests --cases checkout --concurrency 32 --upstream-ms 2 --out "$out/requests/delay32"
npm run bench -- --workload requests --cases checkout --concurrency 8 --upstream-ms 2 --out "$out/requests/delay8"
npm run bench -- --workload sizes
npm run bench -- --out "$out/extended-forward"
npm run bench -- --languages go,java,swift,rust,javascript,voyd --out "$out/extended-reverse"
npm run bench -- --workload ray --steady --out "$out/steady-forward"
npm run bench -- --workload ray --steady --languages go,java,swift,rust,javascript,voyd --out "$out/steady-reverse"
```

The full JSON results, profiles and image previews stay in the ignored output directories. The tables and CSV files here preserve the reported observations. All comparisons are from a single Apple M5 Ultra on Bunny, Darwin 27.3.0 arm64, Node 26.15.1 and V8 14.6.202.34-node.59. Build versions were Rust 1.99.1, Swift 6.4.2, JDK 21.0.13.1, Go 1.27.5 and esbuild 0.28.1. Repeat on the deployment hardware before using these results for capacity planning.
