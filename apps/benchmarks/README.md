# Application benchmarks

Compare Voyd, JavaScript, Rust, Swift, Java and Go on the same HTTP shopping service and a small reflective raytracer. Each program implements both workloads. A Node driver builds the selected targets first, runs one at a time, and checks all responses and rendered frames.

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
npm run bench -- --workload server --clients 2
npm run bench -- --languages go,java,swift,rust,javascript,voyd --out apps/benchmarks/out/reverse
```

The default output is `apps/benchmarks/out/full` or `apps/benchmarks/out/quick`. Each run replaces `results.json` and a PNG per measured renderer in the selected directory. Use a new `--out` directory to keep previous results. The report includes the checkout revision, machine and runtime versions, warmup results, measured samples and RGB hashes. Run on an idle machine. Quick mode verifies setup and correctness with small inputs. Use full runs for comparisons.

| Target | Build and execution | HTTP stack |
| --- | --- | --- |
| Voyd | Local SDK, optimized WasmGC on Node 26 | Voyd `pkg::web` and Node SDK |
| JavaScript | ES modules on the same Node and V8 as Voyd | Node `http`, `URLSearchParams` and `JSON.stringify` |
| Rust | Cargo release build with `Cargo.lock` | Axum and Serde on current-thread Tokio |
| Swift | SwiftPM release build with `Package.resolved` | SwiftNIO with one event loop and Foundation JSON |
| Java | JDK 21, standard JVM with TCP_NODELAY | JDK HttpServer with one request worker and fixed numeric JSON fields |
| Go | Go 1.22 or newer, `go build -trimpath` | net/http and encoding/json with GOMAXPROCS=1 |

Install toolchains for the selected languages and place them on PATH. The first Rust and Swift builds fetch their pinned dependencies. The suite was exercised with Rust 1.99, Swift 6.4, OpenJDK 21 and Go 1.27. On macOS, the runner looks for Homebrew's keg-only `openjdk@21` if `JAVA_HOME` is unset. Set `JAVA_HOME` explicitly to override discovery.

## HTTP service

Each server binds an ephemeral port on `127.0.0.1`. An in-memory catalog holds 512 products. One in five requests reads `GET /api/products/31` with varying IDs. The other four request a quote such as `GET /api/quotes/325?zone=2&member=true`. The cart ID determines twelve lines. The service looks up stock, caps quantities, and computes a subtotal, member discount, tax, shipping and final price in integer cents. No external database, TLS or response cache participates.

The driver checks product boundaries and invalid carts, including 404 and 422 replies. It precomputes a deterministic mix and checks the status, JSON content type and decoded fields of every response against an independent calculation. Each batch starts after all client workers have prepared their inputs. Verification starts after the last response arrives.

- Eight persistent HTTP/1.1 connections keep one request in flight per connection. `--clients 1`, `2` or `4` distributes those eight connections over that many load-generator workers. The default is four.
- Full mode warms up with 24,000 requests, then times five batches of 24,000. Quick mode uses 200 warmup requests and two batches of 500.
- Throughput divides the batch size by elapsed wall time from the earliest client start to the final response body. Latency covers each request through the end of its response. The table shows median batch throughput and the median of the per-batch p95 latencies. The JSON also records p50 and p99.
- These are whole-stack measurements. HTTP parsers, serialization, host calls, client capacity, scheduling and runtime background threads affect the result. A single application worker does not constrain JIT or GC threads. Compare nearby numbers with care and repeat in reverse order.

## Raytracer

Each language renders the same three spheres over a checkerboard. The scene uses 64-bit floating point vectors, a 2×2 sample grid, shadow rays, specular highlights and up to two reflections. Frames alternate between two camera positions. The renderer runs on one application thread.

Full mode renders ten warmup frames and twelve measured frames at 320×180. Quick mode uses two warmups and four measurements at 96×54. The clock covers the render call through the completed RGB buffer. Compilation, instance startup, copying bytes out of Wasm, file I/O, hashing and PNG generation are outside the interval. Each invocation creates fresh output. The Voyd renderer has no Wasm imports. The driver checks the byte count and SHA-256 of every RGB frame against the two agreed reference images for that resolution, including during warmup.

The [JavaScript renderer](javascript/ray.mjs) uses ordinary JavaScript vectors and writes RGB bytes to a fresh `Uint8Array`. All ray calculations run in JavaScript. Both Node targets use the driver's Node executable in separate processes and share [one timing loop](runner/node-ray.mjs). Their report entries record the exact Node and V8 versions.

The table reports the median frame time and its reciprocal in frames per second. Inspect the PNGs in the output directory or read [the Voyd renderer](voyd/ray.voyd) to change the scene. An intentional scene change requires comparing all six renderers again before updating the reference hashes.

## Measured example

Two full runs at `f4dad32b` on an Apple M5 Ultra used Node 26.15.1, Rust 1.99.1, Apple Swift 6.4.2, OpenJDK 21.0.13.1 and Go 1.27.5. The first ran in table order and the second ran in reverse. Both used four client workers. All five programs agreed on both camera positions in every frame.

| Language | HTTP req/s | Reverse req/s | HTTP p95 ms | Reverse p95 ms | ms/frame | Reverse ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Voyd | 47,454 | 46,899 | 0.288 | 0.287 | 514.074 | 514.293 |
| Rust | 121,160 | 132,346 | 0.111 | 0.109 | 5.193 | 5.217 |
| Swift | 97,801 | 101,120 | 0.142 | 0.122 | 6.816 | 6.816 |
| Java | 68,000 | 67,170 | 0.142 | 0.145 | 11.980 | 12.060 |
| Go | 96,854 | 110,427 | 0.160 | 0.149 | 5.267 | 5.359 |

HTTP throughput varied more than frame times. The order of Swift and Go changed between runs. A separate V8 CPU profile over four warm Voyd frames attributed about 41% of samples to the runtime field lookup helper and 14% to vector construction. The optimized module boxes each of the three numeric components. A useful next experiment is to give known record fields fixed offsets and store the numbers directly, then rerun the same pixel checks.
