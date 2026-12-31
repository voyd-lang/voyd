# Application benchmarks

Compare Voyd, JavaScript, Rust, Swift, Java and Go on the same HTTP shopping service and a small reflective raytracer. A Node driver builds the selected targets first, runs one at a time, and checks all responses and rendered frames. Separate opt-in runs compare [effectful and JSON requests](#effectful-and-json-requests) against Node and measure [output sizes](#output-sizes). See [mixed HTTP performance](results/mixed-performance.md) and the [six-language timings and sizes](results/request-performance.md).

The [portable adapter benchmark](adapters/README.md) measures a different boundary. It exercises typed WIT calls, record and byte transfers, and the Markdown package on Node and Wasmtime. See the [Bunny transport comparison](results/adapter-performance.md).

The [static VX measurements](results/vx-static/README.md) compare pure HTML rendering with the original host operation and time complete journal builds. Run the [opt-in workloads](../../tests/performance/README.md#static-vx-rendering-and-site-builds) to compare two checkouts.

The [self-hosting benchmark](#self-hosting) compares a small compiler written in Voyd, JavaScript, Rust and optionally Java. The [compiler and HTTP measurements](results/compiler-and-http.md) break down reservation, representation and request costs, including optimized build time. See the [original profiles](results/selfhost-performance.md) and [staged compiler improvements](results/selfhost-optimizations.md).

For server performance start with the [seven-condition HTTP comparison](#server-comparison) and `npm run bench:server`.

## Run

Use a POSIX host with Node 26 and npm 11. From the repository root, run

```sh
npm ci
npm run bench -- --quick
npm run bench
```

Select a subset to run without the other toolchains. List languages in the desired execution order. Missing tools or incorrect outputs fail the run.

```sh
npm run bench -- --languages voyd,javascript --quick
npm run bench -- --workload ray --languages voyd,rust --out /tmp/voyd-ray
npm run bench -- --workload ray --steady
npm run bench -- --workload server --clients 2
npm run bench -- --languages go,java,swift,rust,javascript,voyd --out apps/benchmarks/out/reverse
```

The default output is `apps/benchmarks/out/full` or `apps/benchmarks/out/quick`. Each run replaces `results.json` and a PNG per measured renderer in the selected directory. Use a new `--out` directory to keep previous results. The report includes the checkout revision, machine and runtime versions, warmup results, measured samples and RGB hashes. Run on an idle machine. Quick mode verifies setup and correctness with small inputs. Use full runs for comparisons.

| Target | Build and execution | HTTP stack |
| --- | --- | --- |
| Voyd (`voyd` or `voyd-selfhost`) | Pinned Voyd seed or current self-hosted compiler, optimized WasmGC on Node 26 | Voyd `pkg::web` and Node SDK |
| JavaScript | ES modules on the same Node and V8 as Voyd | Node `http`, `URLSearchParams` and `JSON.stringify` |
| Rust | Cargo release build with `Cargo.lock` | Axum and Serde on current-thread Tokio |
| Swift | SwiftPM release build with `Package.resolved` | SwiftNIO with one event loop and Foundation JSON |
| Java | JDK 21, standard JVM with TCP_NODELAY | JDK HttpServer with one request worker and fixed numeric JSON fields |
| Go | Go 1.22 or newer, `go build -trimpath` | net/http and encoding/json with GOMAXPROCS=1 |

Install toolchains for the selected languages and place them on PATH. The first Rust and Swift builds fetch their pinned dependencies. The suite was exercised with Rust 1.99, Swift 6.4, OpenJDK 21 and Go 1.27. On macOS, the runner looks for Homebrew's keg-only `openjdk@21` if `JAVA_HOME` is unset. Set `JAVA_HOME` explicitly to override discovery.

## Compiler regression check

Run `npm run bootstrap:selfhost` after building, then `npm run bench:regression`. The [baseline and update instructions](results/selfhost-regression/README.md) cover full builds, edits, phase costs, storage counters and generated programs on both engines. Use `-- --compiler-only` to skip application builds and local HTTP.

Measure retained memory separately with `node --expose-gc scripts/selfhost/retained-memory.mjs --input apps/benchmarks/out/regression/request.json`. This diagnostic alternates 200 edits in one SDK session. It checks every binary against fresh builds and records memory after collection before, during and after the session. Compare `heapUsed` at the same input hash. For another trusted compiler directory pass `--stage`, or omit `--input` to use the current sources. Use the regression runner for timings and process peaks.

## Compiler optimization parity

The [incremental compiler report](results/selfhost-incremental.md) covers builds, edits and execution on V8 and Wasmtime. The [runtime port report](results/selfhost-runtime.md) records the earlier baseline.

`npm run bench:selfhost` builds the full compiler, the bytecode workload and the raytracer through the [pinned Voyd seed](../../packages/compiler/IMPLEMENTATION.md#reproduce-the-compiler) and the rebuilt compiler at the `voyd` and `release` levels. It disables both SDK caches, rotates the build order, excludes four warmups, and measures eight builds per combination. It checks results and instrumented counters separately from timing. Use `-- --quick` for a smoke test. Add `-- --wasmtime` to run all four emitted compilers on Wasmtime with its default heap and a 256 MiB initial heap. Every measured compiler invocation must reproduce stage 3. Raw samples go to `apps/benchmarks/out/selfhost-parity/`.

Run `npm run build` then `npm run bench:incremental` to compare the pinned seed with the packaged compiler on the same sources. This uses fresh Node processes for first-use costs and separate SDKs for uncached, unchanged and single-file edit runs at each level. It measures check-only sessions separately, verifies public analysis and executable hashes against clean builds and records parse, semantic and emission counters in `out/incremental/incremental.json`. See the [session report](results/semantic-edits/README.md). To collect a separate CPU profile, run `node --conditions=voyd-source --import tsx scripts/selfhost/profile.mjs --level voyd --cache none`. Use `--cache memory` for unchanged builds.

Use `-- --project workspace` to isolate the editor suite's 501-file graph. The other projects are `tiny` (two files), `compiler` (the bootstrap sources), `declarations` (a middle edit in one file with 1,001 functions) and `shifted` (the same edit with one additional space that moves the later source spans). All five run by default.

The development command `npm run bench:selfhost` resolves current TypeScript sources with `tsx`. To measure the packaged SDKs, run `npm run build`, `npm run bootstrap:selfhost` and then `node scripts/selfhost/benchmark.mjs --wasmtime`. Run `node scripts/selfhost/phases.mjs` for the separate comparison with every Binaryen optimization pass disabled. Repeat with `--profile` for phase timings. Each probe instruments a disposable copy of the pinned seed or rebuilt Wasm compiler. The runner verifies each output against its corresponding bootstrap stage. They have no effect on the SDK benchmark.

After the bootstrap, `node scripts/selfhost/allocations.mjs` uses Cargo and the workspace's Wasm parser to count struct and array constructions in one closed compiler rebuild. It compares the output of the instrumented copy with the original. To compare revisions on identical inputs, pass a directory containing `stage3.wasm` and `runtime.wasm` with `--stage` and a saved JSON [compiler request](../../scripts/selfhost/driver.mjs) with `--request`. The totals count executed instructions, independent of how the engine stores or eliminates an object.

Application benchmarks use `voyd` for the [verified bootstrap seed](../../packages/compiler/IMPLEMENTATION.md). The `-selfhost` suffix selects the current compiler through the ordinary SDK. Reports from before V-531 used the TypeScript compiler as their control. Keep those results separate. In the server suite, `node-wasm` runs on Node V8, `native` on a Wasmtime AOT image and `native-jit` on Wasmtime JIT. Use distinct output directories to keep both compilers' observations.

```sh
npm run bench -- --workload ray --steady --languages voyd,voyd-selfhost,javascript,rust,swift,java,go
npm run bench -- --workload server --languages voyd,voyd-selfhost,native,native-selfhost,native-jit,native-jit-selfhost,javascript,rust,swift,java,go
npm run bench:server -- --targets node-wasm,node-wasm-selfhost,native,native-selfhost,native-jit,native-jit-selfhost,rust,rust-poll,javascript,go
```

For the experimental Wasmtime driver, set `VOYD_BENCH_COMPILER=voyd` or `VOYD_BENCH_COMPILER=voyd-selfhost` for both `build` and each measurement. The driver keeps the two sets of guest binaries separate.

For the V8 and Wasmtime comparison, install the [native prerequisites](../../native/README.md) and run these commands after the parity benchmark.

```sh
for mode in seed release seed-voyd voyd; do
  node apps/benchmarks/selfhost/stages.mjs save parity-$mode $mode
done
stages=parity-seed,parity-release,parity-seed-voyd,parity-voyd
node apps/benchmarks/selfhost/run.mjs --compare "$stages" --rounds 4 --all-sizes --out apps/benchmarks/out/selfhost-parity/engines
node apps/benchmarks/selfhost/run.mjs --compare "$stages" --rounds 4 --all-sizes --through compile --out apps/benchmarks/out/selfhost-parity/through-compile
```

`seed` and `release` use the pinned and current Voyd compilers at release level. `seed-voyd` and `voyd` run the respective compilers with Voyd optimizations only. A seed snapshot includes its original compiler and both runtime objects. To reproduce a historical TypeScript snapshot, use its original checkout. Add `--matrix` to the callback runner below to compare all four builds on all three engines.

Run `node apps/benchmarks/selfhost/requests.mjs` to compare typed HTTP callbacks on Node and native Wasmtime. It needs loopback sockets and the native prerequisites. It checks the generated callback entries, runs the same [mixed workload](#effectful-and-json-requests) on each build, and verifies every response and customer lookup. Use `--quick` for smoke checks.

The [parity report](results/selfhost-parity.md) separates SDK build cost, artifact sizes and the execution time of each resulting program.

## Self-hosting

Run from the repository root with the Node workspace installed and the Rust toolchain used by the [native host](../../native/README.md). Cargo builds the locked release binaries. The first build may need to fetch dependencies.

```sh
node apps/benchmarks/selfhost/run.mjs --quick
node apps/benchmarks/selfhost/run.mjs
node apps/benchmarks/selfhost/run.mjs --java --steady
node apps/benchmarks/selfhost/run.mjs --java --steady --through compile
node apps/benchmarks/selfhost/run.mjs --profile --rounds 4 --out apps/benchmarks/out/selfhost/profile
```

The [Voyd](selfhost/compiler.voyd), [JavaScript](selfhost/compiler.mjs) and [Rust](selfhost/compiler.rs) implementations read the same generated source. Each call lexes, parses, resolves names, checks types, emits stack bytecode and runs it. The [driver](selfhost/run.mjs) checks token, AST and instruction counts and a digest of all computed values against an [independent recurrence](selfhost/corpus.mjs). It runs the same optimized Voyd module on Node V8, Wasmtime JIT and a Wasmtime native AOT image. No standalone Wasmtime installation is needed.

Add `--java` to include the [Java control](java/MiniCompiler.java). It uses JDK 21 records, indexed trees, a string-keyed HashMap and primitive arrays for the stack and locals. It builds with the same JDK discovery as the renderer. The driver loads both sources before timing and checks every stage against the same oracle. JVM startup and input transfer are excluded. The first full call is recorded separately in `firstMs`.

Full mode measures three module sizes in four rounds, with 24 warmups and 32 measured calls per process. Use `--steady` for 512 warmups and 512 measured calls on **every** target to reduce sensitivity to JVM and V8 warmup. Quick mode runs one small smoke check. Use `--profile` for cumulative stage timings, V8 CPU profiles, Wasmtime copying collector traces, SDK storage counters and a controlled change to argument passing. The [report](results/selfhost-performance.md) explains the controls. Each run writes `results.json` and `samples.csv` under `out/selfhost/` in this directory. The driver appends `-java` and `-steady` to the default run directory when selected. Choose a distinct `--out` to retain earlier runs.

### Comparing compiler changes

Save named builds before and after a compiler edit, keeping the benchmark, toolchains and other workspace dependencies fixed. These commands show a two-build comparison. Run the first command before making the edit and the other two afterwards.

```sh
node apps/benchmarks/selfhost/stages.mjs save before
node apps/benchmarks/selfhost/stages.mjs save after
node apps/benchmarks/selfhost/run.mjs --compare before,after --rounds 6 --profile
```

Each [snapshot](selfhost/stages.mjs) saves the Voyd source, built compiler, shared library and SDK, optimized module, JIT and native binaries, and separately instrumented table counters under `build/selfhost-stages/NAME`. Use a new name to retain a previous build. Snapshots are local to this machine and checkout. The SDK recompiles each snapshot’s own source with its parse cache disabled and verifies every output against the saved bytes. A separate Rust process measures Wasmtime compilation and serialization using the image builder's settings.

The comparison records each source hash alongside its Wasm hash. Snapshots made before source capture use the working copy and must still reproduce the saved Wasm to report compile times.

Comparison mode uses 4,096 bindings and rotates the named builds through the measurement positions. It runs JavaScript, Rust and the optional Java control once per round and each saved module on all three Wasm targets. With `--profile` it collects separate V8 and Wasmtime profiles for each build. Output defaults to `out/selfhost/stages`. The [optimization report](results/selfhost-optimizations.md) includes the eight-build command and explains the timing boundaries.

Use `--through compile` to stop after emitting checked bytecode. The other endpoints are `lex`, `parse` and `full`. With an explicit endpoint, comparison mode skips SDK and Wasmtime build timing and writes to `out/selfhost/through-NAME`. Preflights still check all four results. Optional CPU and collector profiles always cover the full invocation.

## Server comparison

Use this suite for cross-runtime comparisons. The [in-memory HTTP service](#http-service) isolates a smaller amount of work. The [single-case native driver](#native-server-target) is useful for investigating one result. A single zero-delay loopback run can reward a particular interaction with the OS scheduler. Keep all conditions together when publishing numbers.

```sh
npm run bench:server -- --quick
npm run bench:server -- --out apps/benchmarks/out/comparison
node apps/benchmarks/native/report.mjs --suite apps/benchmarks/out/comparison --out apps/benchmarks/out/comparison
```

The [suite](native/suite.mjs) builds once, then starts each target in a fresh process for each condition. It needs the Node workspace, Cargo and Go 1.22+ on Unix. Use `--targets javascript,node-wasm,native,native-jit,rust,rust-poll,go` to specify the default order or select a subset. The second pass reverses the order. Use an even `--rounds` for more pairs. Every process gets the same input schedule. By default results go into a timestamped directory under `apps/benchmarks/out/server/`. A [manual Linux workflow](../../.github/workflows/server-benchmarks.yml) saves the same files. Hosted runners have variable resource contention.

| Condition | Connections | Traffic and interpretation |
| --- | ---: | --- |
| Synchronous | 8 and 32 | Replace file and upstream GETs with memory lookups and checkout with cart. Keep the same prices, GET/POST shares and cart payloads. This isolates synchronous dispatch, validation and pricing over HTTP. |
| Loopback | 8 and 32 | All seven routes in the [mixed workload](#effectful-and-json-requests). Includes real warm-file reads and a separate HTTP service without added delay. Sensitive to kernel scheduling. |
| Delayed | 8 and 32 | Same mix. The upstream worker requests a 2 ms timer on 25% of calls. Timer granularity and queueing affect the actual delay. |
| Paced | 32 | The delayed mix at a common 20,000 scheduled requests/s. Compare latency and how closely clients achieve the offered rate. Throughput here is load-limited. |

**What the numbers cover**

- One machine runs the server, four Node load-generator workers and a Node upstream worker over persistent HTTP/1.1 on loopback. The clients compete for CPU with the application. Files are hot in the OS cache. There is no TLS, database, separate network, production trace or dedicated CPU pinning. Go uses GOMAXPROCS=1. Application workers can still use runtime helper threads.
- The [route selector](requests/cases.mjs) permutes each block of 20 using the absolute request index and `--seed` (default 73 in the suite). This avoids repeating the same phase in each worker and preserves the route weights. Workers get contiguous input ranges. Concurrent completion order can differ. Individual drivers keep the original order unless given a seed.
- The first six conditions are closed loop. One completed response frees a slot for the next request. These runs reduce offered traffic when the service stalls. In the paced case each batch instead starts from a shared monotonic deadline. Workers interleave scheduled arrivals 50 µs apart, up to 32 outstanding requests across workers. Late arrivals stay queued and drain before the batch ends. Latency starts at the scheduled instant. See dispatch lag and time from dispatch to final body separately. Node timers may bunch arrivals. Percentiles of the components do not add.
- Each process handles preflight checks and 24,000 warmups, then five timed batches of 24,000 requests. Clients prepare cases before timing and validate every status, content type and parsed receipt afterwards. The driver also verifies the total completed account lookups including preflights and warmup. Any discrepancy, request failure or timeout fails the run. A partial run cannot produce a verified suite summary. Quick runs use one pass, 200 warmups and two batches of 500 for correctness only.
- Throughput is all timed responses divided by the sum of timed batch durations. Latency percentiles use nearest ranks across all timed requests in a process. The summary reports medians of process results and the full range of process throughput. No outlier trimming or cross-scenario score. Two passes show order sensitivity but do not establish statistical significance.
- User and kernel CPU time, voluntary and involuntary context switches are server-process deltas from post-warmup to post-measurement snapshots divided by the number of timed requests (switches per 1,000). This includes helper threads, background work between batches and a small amount of audit work. It excludes the clients and upstream service. Peak RSS includes startup. Node reports process resources by IPC, native and Go use a signal, and the Rust comparison uses an extra untimed audit request. The [target descriptions](#native-server-target) explain the application and host differences.

**Reading the output**

`suite.json` describes the conditions. Each subdirectory retains JSON with machine and version information, per-process observations, route counts, preflights plus warmup and timed lookup totals, and batch statistics. The report verifies completeness and accounting. It cannot reconstruct individual request samples from percentiles.

| File | Grain |
| --- | --- |
| `native-summary.csv` | Each target and condition, including range, CPU split, switches, memory and latency |
| `native-http.csv` | Each process, with settings, checks, CPU counters and process peaks |
| `native-batches.csv` | Warmup and all measured batches, with elapsed time, throughput and tails |
| `native-routes.csv` | Each route within a measured process, with request counts and latency percentiles |

## HTTP service

Each server binds an ephemeral port on `127.0.0.1`. An in-memory catalog holds 512 products. One in five requests reads `GET /api/products/31` with varying IDs. The other four request a quote such as `GET /api/quotes/325?zone=2&member=true`. The cart ID determines twelve lines. The service looks up stock, caps quantities, and computes a subtotal, member discount, tax, shipping and final price in integer cents. No external database, TLS or response cache participates.

The driver checks product boundaries and invalid carts, including 404 and 422 replies. It precomputes a deterministic mix and checks the status, JSON content type and decoded fields of every response against an independent calculation. Each batch starts after all client workers have prepared their inputs. Verification starts after the last response arrives.

- Eight persistent HTTP/1.1 connections keep one request in flight per connection. `--clients 1`, `2` or `4` distributes those eight connections over that many load-generator workers. The default is four.
- Full mode warms up with 24,000 requests, then times five batches of 24,000. Quick mode uses 200 warmup requests and two batches of 500.
- Throughput divides the batch size by elapsed wall time from the earliest client start to the final response body. Latency covers each request through the end of its response. The table pools all timed responses and divides by total timed batch duration. The JSON also records p50, p95, p99 and maximum latency. Earlier published runs use medians of batch statistics. The native report labels the aggregation method.
- These are whole-stack measurements. HTTP parsers, serialization, host calls, client capacity, scheduling and runtime background threads affect the result. A single application worker does not constrain JIT or GC threads. Compare nearby numbers with care and repeat in reverse order.

## Raytracer

Each language renders the same three spheres over a checkerboard. The scene uses 64-bit floating point vectors, a 2×2 sample grid, shadow rays, specular highlights and up to two reflections. Frames alternate between two camera positions. The renderer runs on one application thread.

Full mode renders ten warmup frames and twelve measured frames at 320×180. Quick mode uses two warmups and four measurements at 96×54. The clock covers the render call through the completed RGB buffer. Compilation, instance startup, copying bytes out of Wasm, file I/O, hashing and PNG generation are outside the interval. Each invocation creates fresh output. The Voyd renderer has no Wasm imports. The driver checks the byte count and SHA-256 of every RGB frame against the two agreed reference images for that resolution, including during warmup.

The [JavaScript renderer](javascript/ray.mjs) uses ordinary JavaScript vectors and writes RGB bytes to a fresh `Uint8Array`. All ray calculations run in JavaScript. Both Node targets use the driver's Node executable in separate processes and share [one timing loop](runner/node-ray.mjs). Their report entries record the exact Node and V8 versions.

The table reports the median frame time and its reciprocal in frames per second. Inspect the PNGs in the output directory or read [the Voyd renderer](voyd/ray.voyd) to change the scene. An intentional scene change requires comparing all six renderers again before updating the reference hashes.

For a longer comparison, `--workload ray --steady` runs 60 warmup frames and then 60 timed frames at 320×180, with the same timing boundaries and camera checks. Results default to `out/steady`. This can expose a late change in JIT performance that the original 10-frame warmup misses. Inspect the per-frame samples before drawing conclusions.

## Effectful and JSON requests

`--workload requests` compares [Voyd](voyd/requests.voyd) and [JavaScript](javascript/requests.mjs) in isolation from the six-language suite. See the [optimized mixed workload and profiles](results/mixed-performance.md) and the [initial comparison, renderer and sizes](results/request-performance.md).

```sh
npm run bench -- --workload requests --quick
npm run bench -- --workload requests --rounds 2 --out apps/benchmarks/out/requests/paired
npm run bench -- --workload requests --cases mixed --steady --rounds 3
npm run bench -- --workload requests --cases checkout,mixed --concurrency 32
npm run bench -- --workload requests --cases mixed --json-format reordered --rounds 3 --out apps/benchmarks/out/requests/reordered
npm run bench -- --workload requests --cases checkout --upstream-ms 2 --concurrency 8
npm run bench -- --workload requests --observe full --out apps/benchmarks/out/requests/profile
```

All routes return a priced receipt. The driver owns the [inputs, independent price calculation, preflights and expected lookup counts](requests/cases.mjs). Both servers use the same [account data and host I/O](requests/customers.mjs). A separate worker serves the account endpoint on loopback. It can wait an extra `--upstream-ms` before sending its JSON response. The fixture uses only temporary files and ephemeral loopback ports.

| Case | Work | Share in `mixed` |
| --- | --- | ---: |
| `local` | GET with computed discount | 25% |
| `effect` | GET with synchronous memory lookup | 15% |
| `file` | GET with async positional read of a warm file | 10% |
| `upstream` | GET with a second HTTP request | 10% |
| `json` | POST customer and zone as JSON | 10% |
| `cart` | POST a JSON cart with 12 line records | 15% |
| `checkout` | POST the same cart and query the HTTP account service | 15% |

The `sync` control replaces the asynchronous operations as described in the [server comparison](#server-comparison). Use `--seed N` for reproducible route shuffling, and `--rate N` to schedule N requests per second across the client workers. Both flags also work with the native HTTP driver. Every case runs in a fresh process, including the interleaved `mixed` case. Each round runs both language orders unless only one language is selected. One round is the default. The client settings and batch sizes match the main HTTP benchmark. Set `--concurrency` to a multiple of `--clients` between 1 and 256. Use separate output directories for each experiment. `results.json` includes every batch, a per-process audit of completed I/O and the median across processes. The default directory is `out/requests/full` or `out/requests/quick` under this app.

For a longer run, `--workload requests --steady` warms each server with 120,000 requests, then measures 15 batches of 24,000. This checks whether the comparison changes as the JS and Wasm engines optimize hot code. It uses `out/requests/steady` by default and runs separately from `--quick` and `--observe`.

The default `--json-format compact` uses declaration order. Use `--json-format reordered` to reverse fields at both levels without changing the byte count, or `--json-format pretty` to indent the same input by two spaces. Both implementations receive the same bytes in each run. The client prepares the payloads before timing. Inputs, pricing, lookup counts and the response oracle stay fixed.

Use `--observe counters` separately for server CPU, V8 allocation and GC measurements or `--observe full` to also collect CPU and allocation samples in separate runs. These write `profiles.json` and the underlying profiles. On the `local` case, `general` forces the same optimized Voyd handler through the full request path. The control runs only in an instrumented child. Compare throughput using ordinary runs without probes.

## Output sizes

```sh
npm run bench -- --workload sizes
npm run bench -- --workload sizes --languages voyd,javascript
```

`sizes` builds server and renderer separately and runs the quick correctness checks against both variants of every selected artifact. For Voyd and JS it also verifies the extended service using `mixed`. The report in `out/sizes/results.json` gives raw and gzip-9 bytes for each file and package, with Node launchers measured separately. Node artifacts go under the output directory’s `build/` subdirectory. The report also records Voyd ABI metadata and source map payload sizes. See [build flags and runtime boundaries](results/request-performance.md#output-sizes) before comparing languages. Native builds require `strip` for Swift and `codesign` on macOS. Java uses the JDK `jar` tool.

## Measured example

Two full runs on Bunny at `bdf5db9f` used the unchanged six programs, clients, scene and RGB hashes. The first ran in table order and the second in reverse. The machine has an Apple M5 Ultra. Both Node targets used Node 26.15.1 with V8 14.6.202.34-node.59. The other toolchains were Rust 1.99.1, Apple Swift 6.4.2, OpenJDK 21.0.13.1 and Go 1.27.5. Every language passed all 144,007 HTTP checks and all 22 frame checks in each full run. Quick mode also passed for all six.

| Language | HTTP req/s | Reverse req/s | HTTP p95 ms | Reverse p95 ms | ms/frame | Reverse ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 93,986 | 94,038 | 0.1528 | 0.1555 | 8.454 | 8.437 |
| JavaScript | 107,428 | 106,390 | 0.1514 | 0.1493 | 17.948 | 17.958 |
| Rust | 117,260 | 108,943 | 0.1098 | 0.1103 | 5.006 | 5.009 |
| Swift | 97,414 | 93,526 | 0.1665 | 0.1773 | 6.960 | 6.943 |
| Java | 73,268 | 70,597 | 0.1725 | 0.2017 | 12.617 | 12.829 |
| Go | 94,123 | 98,046 | 0.1653 | 0.1665 | 5.309 | 5.365 |

Voyd handled 87.5% and 88.4% of JavaScript throughput here with p95 within 5%. An independent [seven-round comparison](results/release-performance.md) measured 90.2% and 91.7% of JavaScript, and 99.0% and 101.7% of the original scalar prototype. The spread matters when interpreting small differences. Timing is outside the correctness suite.

The optimized Voyd renderer ran about 2.1 times as fast as the JS renderer. To separate compiler changes from changes in machine conditions, I reran the identical Voyd source and ray driver on `d70e4a0c` and `bdf5db9f` in both orders. The previous compiler took 518.902 and 518.993 ms/frame. Release took 8.443 and 8.391 ms/frame, about 61–62 times faster with identical pixels. The renderer exercises small temporary vectors, calls, numeric fields and byte writes. This compares the entire release pipeline, so it does not isolate any one pass.

## Compare the SDK and scalar prototype

```sh
node apps/benchmarks/profile/matched.mjs --parity
```

This runs the production Voyd server, a prototype with scalar arguments and the ordinary JavaScript application in both directions. Both Voyd targets run once per compiler in each direction. The `-selfhost` suffix selects the Voyd compiler for that target. Omit `--parity` for the object and packed-array comparison or use `--routes` to compare routing strategies.

Use `--rounds N` to change the default of three parity rounds and `--baseline /path/to/built/checkout` to also run the earlier SDK and its version of the prototype. The driver checks that the two checkouts use identical server sources, launchers and prototype code. Results go to `apps/benchmarks/out/profile/parity.json` by default. Use `--out DIR` to preserve previous runs. See the [profiling commands](results/release-performance.md#reproduce) for the full experiment.

## Before release optimization

Two full runs at `ee84f991` on Bunny (Apple M5 Ultra) used Node 26.15.1 with V8 14.6.202.34-node.59, Rust 1.99.1, Apple Swift 6.4.2, OpenJDK 21.0.13.1 and Go 1.27.5. The first ran in table order and the second ran in reverse. Both used four client workers. Each implementation passed 144,007 HTTP checks per run, including warmup and preflight. All 22 frames per target matched the original RGB hashes in each run.

| Language | HTTP req/s | Reverse req/s | HTTP p95 ms | Reverse p95 ms | ms/frame | Reverse ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 48,124 | 47,391 | 0.294 | 0.282 | 517.164 | 514.505 |
| JavaScript | 116,535 | 114,819 | 0.145 | 0.142 | 17.932 | 16.932 |
| Rust | 125,235 | 120,541 | 0.110 | 0.110 | 5.076 | 5.023 |
| Swift | 99,785 | 98,520 | 0.122 | 0.148 | 6.796 | 6.858 |
| Java | 67,951 | 68,758 | 0.147 | 0.147 | 12.408 | 12.331 |
| Go | 111,706 | 103,929 | 0.149 | 0.160 | 5.291 | 5.270 |

JavaScript served 2.42 times as many requests per second as Voyd in both orders. Voyd took 28.8 to 30.4 times as long to render each frame. These ratios describe two different workloads.

The separate [server performance study](results/server-performance.md) profiles the HTTP path and compares experimental bindings against JavaScript with the same Node listener. Those experiments do not change the six application targets.

A separate V8 CPU profile over four warm Voyd frames on that revision attributed about 41% of samples to the runtime field lookup helper and 14% to vector construction. That compiler boxed each numeric component. Release builds now use typed fields and replace many temporary vectors with scalar values.

## Native server target

Use `npm run bench:server` for the [complete set of comparisons](#server-comparison). The following single-condition runs are useful for diagnosis.

See [the Go comparison](results/go-performance.md), [native performance on Bunny](results/native-performance.md) and [how to build a native app](../../native/README.md). The `native` command builds the real Wasmtime host with [three explicit Rust grants](native/src/main.rs), compiles [the mixed Voyd app](voyd/requests.voyd) once and runs a verified comparison. It needs Node 26, the npm workspaces, Rust 1.97 or later, Cargo and a Unix host. Run from the repository root.

```sh
node apps/benchmarks/wasmtime/run.mjs native --quick
node apps/benchmarks/wasmtime/run.mjs native --rounds 4 --out apps/benchmarks/out/native/mix8
node apps/benchmarks/wasmtime/run.mjs native --concurrency 32 --upstream-ms 2 --rounds 2 --out apps/benchmarks/out/native/delay
node apps/benchmarks/native/report.mjs apps/benchmarks/out/native/{mix8,delay}/native.json --out apps/benchmarks/out/native/report
```

Both `native` and `requests` default to the interleaved `mixed` case. Choose `--cases local,effect,file,upstream,json,cart,checkout` for isolated endpoints. Use `--json-format reordered` or `--json-format pretty` for alternative spellings. `--steady` selects the longer warmup and 15 measured batches used by the SDK comparison. One round runs each target in a fresh process, alternating the target order between rounds. Use a separate output directory per run. The report command checks completeness, medians and lookup counts, then prints results. Its optional `--out` directory receives per-process and per-batch CSVs.

| Target | Program and host |
| --- | --- |
| `javascript` | JavaScript on Node with `node:http` |
| `node-wasm` | Node SDK serving the optimized Wasm file |
| `native` | Standalone Voyd AOT image with the production Wasmtime, HTTP and effect runtime |
| `native-jit` | Same host, compiles the embedded Wasm on startup |
| `rust` | Handwritten Rust pricing on Hyper with a local task per connection |
| `rust-poll` | Same Rust code using the native host's connection polling strategy |
| `go` (optional) | Go 1.22+ on Unix, net/http and encoding/json, GOMAXPROCS=1 |
| `go-2`, `go-4`, `go-8`, `go-16` (optional) | Same Go server, GOMAXPROCS set to the specified value |
| `go-default` (optional) | Same binary with the GOMAXPROCS environment override removed |
| `voyd` (optional) | SDK compiling the source inside the Node server |

Include both Go targets with `node apps/benchmarks/wasmtime/run.mjs native --quick --targets go,go-default,native`. The [Go server](go/requests) uses a shared HTTP transport, a positional file read for each file lookup and a typed JSON decoder that checks required fields. The runner snapshots completed reads, process CPU and peak RSS using the same signal protocol as the native host. The process report records the actual Go runtime version and scheduler setting. A scheduler setting limits parallel Go code execution, without pinning OS threads to a core.

Use `--targets native` for a fast correctness check of the new host. To reuse binaries, use `requests --targets javascript,node-wasm,native,native-jit,rust,rust-poll` after `native`. That action writes `requests.json`. Rebuild after source changes. To include the earlier codec controls, also run `build` and `verify` below. `both-poll` repeats `both` using the native host's connection polling strategy.

The Rust implementations share [the same account and resource code](requests/accounts.rs). Native production hosts use an out-of-band `SIGUSR1` snapshot. Pricing, route definitions and status decisions execute in Voyd. The production host has no special audit endpoint, fixture routes or generated Wasm JSON adapter.

## Wasmtime experiments

See the [Bunny measurements](results/wasmtime-performance.md). The opt-in runner builds the same Voyd application Wasm for V8 and Wasmtime 51 with Cranelift. It requires Node 26, npm workspace dependencies and Cargo on a Unix host. The first build fetches locked dependencies. Run from the repository root and rebuild after editing the compiler, Voyd program, Rust host or adapter.

```sh
node apps/benchmarks/wasmtime/run.mjs build
node apps/benchmarks/wasmtime/run.mjs verify
node apps/benchmarks/wasmtime/run.mjs kernels --rounds 4
node apps/benchmarks/wasmtime/run.mjs ray --rounds 2
node apps/benchmarks/wasmtime/run.mjs memory
node apps/benchmarks/wasmtime/run.mjs requests --rounds 4
```

Add `--quick` to a measurement command for a correctness smoke test. Results go to `out/wasmtime/full` or `out/wasmtime/quick` under the benchmark directory. Supply a separate `--out` per run to retain data. One round visits each selected target once. Even-numbered passes run in reverse order.

The ray command uses the steady camera protocol plus a shorter optimized/default control. Wasmtime's `copying`, `drc` and `null` runs precompile and reload the module and its bridge. The `copying-jit` run compiles the same Wasm directly with the copying collector. These setup costs are recorded separately from frame time. The memory command samples V8 heap allocation separately from the performance runs.

`requests` accepts the usual `--cases`, `--json-format` and `--concurrency` options. Use `--targets javascript,voyd,rust,packed,both,drc` for a subset. JavaScript and Voyd use the existing Node launchers. The original Rust and Wasmtime experiment targets share a Hyper listener and account services. The Rust control has its own pricing implementation. The other native processes execute the Voyd handlers.

| Target | Input | Output | Collector |
| --- | --- | --- | --- |
| `rows` | Serde, one guest call per line | Serde | Copying |
| `packed` | Serde, packed integer rows | Serde | Copying |
| `decode` | UTF-8, generated decoder | Serde | Copying |
| `encode` | Serde, packed integer rows | Generated encoder | Copying |
| `both` | UTF-8, generated decoder | Generated encoder | Copying |
| `drc` | Same as `both` | Same as `both` | Deferred reference counting |
| `null` | Same as `both` | Same as `both` | No reclamation |

The experimental executable is a loopback benchmark for the trusted seven-route fixture. Keep it isolated from untrusted traffic. The null collector is a bounded diagnostic in a fresh process and will exhaust memory in a long-running service. `verify` checks codec limits, overlapping checkouts, suspension cancellation on disconnect and subsequent recovery. The driver verifies every timed reply and audits account reads, outstanding requests and decoder use outside the measured batches.
