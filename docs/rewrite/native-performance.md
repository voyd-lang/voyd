# Native mixed HTTP on Bunny

The [production Wasmtime host](native.md) runs the [same Voyd app](../../apps/benchmarks/voyd/requests.voyd) as Node. Server-side routing, OpenAPI, task groups, effect handling, general JSON input and response encoding all run through the shipping host. The [benchmark executable](../../apps/benchmarks/native/src/main.rs) adds three account grants and process accounting. It uses the same image crate as `voyd build --target native`. There is no fixture router or generated Wasm JSON module in that executable.

**Native AOT used 7.9–9.0 MiB peak RSS** in the main comparisons and delivered higher throughput and lower p95 than JavaScript at both connection counts. The throughput gap narrowed with a longer warmup, reversed slightly with upstream delay, and depended on the endpoint. These are comparisons of complete single-instance servers on loopback.

## Mixed workload

Throughput is requests per second. Latency is the median of per-process p95s in microseconds, measured by the HTTP clients. RSS is the median peak across server processes, including startup.

| Stack | Req/s at 8 | p95 µs | Peak MiB | Req/s at 32 | p95 µs | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JavaScript on Node | 77,438 | 201 | 102.54 | 79,419 | 785 | 100.16 |
| Voyd on Node, precompiled Wasm | 71,072 | 204 | 155.27 | 74,125 | 816 | 157.94 |
| Voyd native AOT | 82,795 | 178 | 7.92 | 86,186 | 639 | 9.04 |
| Voyd native JIT | 83,803 | 177 | 16.61 | 87,670 | 626 | 17.69 |
| Rust, original listener | 67,742 | 237 | 4.66 | 81,515 | 730 | 5.77 |
| Earlier Wasmtime generated codec experiment, copying | 70,023 | 225 | 15.92 | 84,912 | 725 | 17.00 |
| Earlier Wasmtime generated codec experiment, deferred reference counting | 79,791 | 237 | 15.77 | 89,986 | 754 | 16.80 |

Native AOT throughput was 6.9% higher than JavaScript at 8 connections and 8.5% higher at 32. Its p95 was about 11% and 19% lower, respectively. The advantage did not extend to every percentile. At eight connections native p99 was 310 µs and JavaScript p99 was 303 µs. At 32 the respective p99s were 1,008 and 1,149 µs.

| Server process | Req/s range at 8 | CPU µs/req at 8 | Req/s range at 32 | CPU µs/req at 32 |
| --- | ---: | ---: | ---: | ---: |
| JavaScript | 74,121–79,655 | 14.29 | 78,847–83,071 | 13.96 |
| Voyd on Node | 69,163–72,302 | 16.22 | 71,445–76,465 | 15.84 |
| Voyd native AOT | 81,065–85,252 | 12.57 | 85,674–88,687 | 11.99 |
| Voyd native JIT | 82,430–85,182 | 12.40 | 84,201–89,285 | 11.98 |
| Rust, original listener | 66,518–68,398 | 14.28 | 80,318–84,064 | 12.17 |

Ranges span six fresh processes. JIT and AOT overlap. Choose AOT for the smaller runtime and low peak memory. Both run Cranelift machine code during service. Native AOT peak RSS was about 92% lower than JavaScript at eight connections and 91% lower at 32. Loading a precompiled module on Node excludes Voyd compiler work from the measured process. Running through a CLI parent would also consume memory in the parent.

### When an upstream service takes time

One quarter of requests call a second HTTP service. Adding a 2 ms timer to that service at 32 connections largely erased the baseline throughput differences. This uses four fresh server processes per target.

| Stack | Req/s | p95 ms | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: |
| JavaScript | 42,221 | 2.953 | 16.97 | 110.11 |
| Voyd on Node | 41,524 | 2.888 | 18.46 | 153.23 |
| Voyd native AOT | 41,619 | 3.028 | 16.60 | 10.05 |
| Voyd native JIT | 41,859 | 3.006 | 16.34 | 18.67 |
| Rust, original listener | 43,461 | 2.769 | 13.43 | 6.28 |

At this delay AOT trailed JavaScript by 1.4% on throughput and had about 75 µs higher p95. A real datastore, remote network, TLS or saturated backend could change the ranking further.

### Longer runs and JSON field order

Two further passes at eight connections used 120,000 warmups and 360,000 timed requests per process. The throughput gap to JavaScript narrowed to 3.7%. The AOT process still peaked near 8 MiB. This short stress test does not establish a memory bound for an indefinitely running application.

| Stack | Req/s | p95 µs | p99 µs | Peak MiB |
| --- | ---: | ---: | ---: | ---: |
| JavaScript | 82,885 | 172 | 268 | 109.09 |
| Voyd on Node | 74,624 | 189 | 295 | 162.02 |
| Native AOT | 85,982 | 169 | 291 | 7.97 |
| Native JIT | 85,370 | 170 | 300 | 16.65 |
| Rust, polled connections | 69,604 | 221 | 266 | 4.71 |

Two shorter passes per spelling used the regular five measured batches at eight connections. With reversed JSON field order at both levels AOT reached 82,884 requests/s, JavaScript 80,001 and Voyd on Node 69,522. With two-space indentation the respective results were 83,118, 75,713 and 68,870. Native throughput held up when requests departed from the compact spelling.

### Single routes at eight connections

Each cell shows thousands of requests/s followed by p95 in µs. These are independent runs in both target orders. In particular the weighted average of throughputs does not predict the mixed test. Asynchronous and local requests compete for different resources and can overlap.

| Endpoint | JS | Node Voyd | Native AOT | Rust (original) | Prototype (copying) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `local` | 121.9 / 144 | 118.0 / 148 | 117.7 / 117 | 130.4 / 105 | 132.3 / 108 |
| `effect` | 130.9 / 141 | 111.5 / 138 | 114.4 / 122 | 141.2 / 103 | 123.3 / 111 |
| `file` | 78.0 / 185 | 76.1 / 189 | 77.8 / 197 | 74.7 / 173 | 74.6 / 183 |
| `upstream` | 55.8 / 225 | 48.6 / 261 | 65.7 / 212 | 55.8 / 216 | 61.1 / 218 |
| `json` | 104.4 / 161 | 108.9 / 133 | 116.8 / 121 | 132.8 / 107 | 128.1 / 111 |
| `cart` | 100.4 / 143 | 98.2 / 132 | 83.9 / 141 | 133.7 / 110 | 116.1 / 123 |
| `checkout` | 47.3 / 255 | 43.5 / 246 | 52.0 / 215 | 57.5 / 223 | 64.7 / 204 |

The largest single-route deficit to JavaScript was the 12-line cart (about 16%). The corresponding checkout includes an HTTP lookup, and the native host led JavaScript there by about 10%. Serving an upstream-only quote was about 18% faster. Synchronous memory effects trailed by roughly 13%. File throughput was very close.

The general native path builds checked JSON values and writes each typed line through a compiler-exported vector writer. A focused next experiment would measure a typed streaming reader and bulk transfer on carts, preserving duplicate checks, error paths and the single-invocation rule. The current measurements do not separate parsing, allocation, transfer and application work.

## How much does the listener explain?

The Rust server and the [earlier Wasmtime experiment](wasmtime-performance.md) originally used a Tokio `LocalSet` with a task per connection. The production host polls connection futures from the same owner as the guest. A second comparison swapped the two original servers to the same `FuturesUnordered` strategy and Hyper header timeout as the production host. It kept their routing, accounts, pricing and output logic intact. These are four new processes per cell.

| Server | Req/s at 8 | p95 µs | CPU µs/req | Req/s at 32 | p95 µs | CPU µs/req |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JavaScript | 78,286 | 194 | 14.27 | 78,609 | 810 | 14.01 |
| Node Voyd, precompiled | 69,921 | 212 | 16.34 | 71,807 | 839 | 15.97 |
| Voyd AOT | 82,011 | 183 | 12.78 | 86,168 | 643 | 11.98 |
| Voyd JIT | 82,418 | 182 | 12.72 | 86,363 | 636 | 11.98 |
| Rust, task per connection | 67,611 | 231 | 14.21 | 81,130 | 737 | 12.24 |
| Rust, polled connections | 67,695 | 231 | 14.16 | 79,745 | 722 | 12.42 |
| Prototype, task per connection | 70,085 | 223 | 14.35 | 84,468 | 715 | 12.14 |
| Prototype, polled connections | 71,715 | 211 | 14.05 | 82,495 | 702 | 12.59 |

The Rust throughput difference from changing listener strategy was below 2% at either concurrency. This control cannot explain the whole difference between the native app and the Rust server. It narrows one variable. The Rust control has a smaller feature surface and wins several single-route tests. Kernel scheduling, connection reuse and how I/O overlaps with synchronous work can affect aggregate capacity. We did not isolate those effects or compare the cost of raw pricing instructions in this test.

Using the polled listener, we also repeated three individual routes twice in reverse target orders. The cells show thousands of requests/s and p95 in µs. The relative cost on the cart route remains visible.

| Endpoint | AOT | Rust polled | Prototype polled |
| --- | ---: | ---: | ---: |
| `local` | 119.1 / 115 | 133.8 / 104 | 122.2 / 110 |
| `cart` | 83.1 / 152 | 133.6 / 112 | 116.7 / 128 |
| `checkout` | 50.8 / 254 | 57.4 / 223 | 62.7 / 216 |

### Packaging and launch

All three production Voyd configurations consume the same optimized 82,462-byte Wasm module. Its SHA-256 was `659ba02eaa4259a3251e7d8185461494692ebf18725835ace8deb02460edfa36`. We compared it byte for byte with the earlier prototype's guest file and with output from the installed `voyd build` command. The prototype additionally requires a generated companion module.

| Host | Time to listen (ms) | Peak MiB | Mixed app size on disk |
| --- | ---: | ---: | --- |
| JavaScript on Node | 30.87 | 102.93 | Node and JS sources |
| Node compiling Voyd at startup | 448.00 | 368.42 | Node, compiler, SDK and sources |
| Node serving precompiled Voyd | 41.17 | 153.79 | Node, serving package and Wasm |
| Native AOT | 2.86 | 7.95 | 4,303,296 bytes (4.10 MiB) |
| Native JIT | 24.73 | 16.69 | 11,449,952 bytes (10.92 MiB) |
| Rust control, polled | 2.17 | 4.69 | Combined experimental driver, size omitted |

These medians come from the four `control8` follow-up runs. The driver times process spawn to receipt of the ready line. This includes host initialization and route registration with warm filesystem caches. It excludes Cargo, ahead-of-time compilation, installation, first request latency and client warmup. Both stripped native executables include the application-specific grants, HTTP server and Wasmtime. The AOT executable excludes the Cranelift compiler. Native payload sizes depend on the target and build settings.

## Measurement details

Runs started on 24 December 2026 UTC on Bunny, an Apple M5 Ultra with macOS 27.3 (Darwin 27.3.0 arm64), Node 26.15.1, V8 14.6.202.34-node.59, Rust 1.99.1 and Wasmtime 51.0.0. The main runs used commit `13eecb33`. The follow-up listener, launch and steady runs used `064e589c`. See [all server processes](native-http.csv) and [all batches](native-batches.csv). In all, 286 fresh server processes handled 44,552,880 verified replies including 36,720,000 timed requests. Each row is keyed by experiment, zero-based round, workload and target. The warmup batch is labeled `warmup`.

- The mix repeats every 20 requests. Local pricing contributes 25%, an in-memory effect 15%, asynchronous positional file reads 10%, HTTP lookups 10%, flat JSON posts 10%, 12-line carts 15% and 12-line checkouts with an HTTP lookup 15%. The file is warm. A separate Node worker serves account data over loopback. The Rust hosts share their [account services](../../apps/benchmarks/requests/accounts.rs). The two Node programs share [theirs](../../apps/benchmarks/requests/customers.mjs).
- Four client workers maintain a total of 8 or 32 HTTP/1.1 keep-alive connections, one outstanding request per connection. This is closed-loop load. Each batch ends when its last client finishes. Throughput includes sending requests and receiving complete bodies. The client prepares inputs ahead of time and verifies status, JSON content type and parsed response data after each timed interval.
- A fresh process runs 42 mixed preflight probes, 24,000 warmup requests and five batches of 24,000. Server-side counters must match the independent oracle. This amounts to 144,042 checked replies and exactly 21,602 memory reads, 14,402 file reads and 36,008 upstream reads per ordinary mixed process. Each round visits each selected target once, reversing the order every other round. The longer steady run uses 120,000 warmup requests and 15 batches.
- Take a median over batches for each server process, then a median across processes for the same configuration. Percentiles are per-batch client observations. The report uses medians of those percentiles. Individual route runs and JSON variants have only two passes apiece. Small differences in those rows have high uncertainty.
- The server CPU counters cover the span from after warmup to after verification, including any background work between batches. Divide by the number of timed requests. Peak RSS uses the server process lifetime high-water mark via `getrusage` or Node's `process.resourceUsage()`. It excludes the driver, build, account server and any separate CLI. The WasmGC capacity reported by Wasmtime is only one part of memory. A V8 allocation counter and a Wasmtime heap capacity describe different things.
- These are single-instance loopback results. The host also matters. Native HTTP parsing, connection scheduling and outbound clients differ from Node. Rust and Wasmtime use single-threaded Tokio with up to four blocking workers for file reads. A latency difference between stacks cannot be attributed exclusively to the language, garbage collector or compiler.

## Reproduction

Use the [native benchmark prerequisites](../../apps/benchmarks/README.md#native-server-target). Run after `npm ci` from a clean checkout on a Unix host. The quick build prepares the native executables. The separate `build` and `verify` commands prepare and check the earlier prototype for the control columns. Do not overlap timed runs with builds.

```sh
cd apps/benchmarks
node wasmtime/run.mjs native --quick --out out/native/smoke
node wasmtime/run.mjs build
cmp build/native/requests.wasm build/wasmtime/guest/requests.wasm
node wasmtime/run.mjs verify

node wasmtime/run.mjs requests --cases mixed --concurrency 8 --rounds 6 \
  --targets javascript,node-wasm,native,native-jit,rust,both,drc --out out/native/mix8
node wasmtime/run.mjs requests --cases mixed --concurrency 32 --rounds 6 \
  --targets javascript,node-wasm,native,native-jit,rust,both,drc --out out/native/mix32
node wasmtime/run.mjs requests --cases mixed --concurrency 32 --rounds 4 --upstream-ms 2 \
  --targets javascript,node-wasm,native,native-jit,rust --out out/native/delay32
node wasmtime/run.mjs requests --cases local,effect,file,upstream,json,cart,checkout --concurrency 8 --rounds 2 \
  --targets javascript,node-wasm,native,rust,both --out out/native/routes8
node wasmtime/run.mjs requests --cases mixed --concurrency 8 --rounds 2 --json-format reordered \
  --targets javascript,node-wasm,native,rust --out out/native/reordered8
node wasmtime/run.mjs requests --cases mixed --concurrency 8 --rounds 2 --json-format pretty \
  --targets javascript,node-wasm,native,rust --out out/native/pretty8
node wasmtime/run.mjs requests --cases mixed --concurrency 8 --rounds 4 \
  --targets javascript,voyd,node-wasm,native,native-jit,rust-poll,rust,both-poll,both --out out/native/control8
node wasmtime/run.mjs requests --cases mixed --concurrency 32 --rounds 4 \
  --targets javascript,node-wasm,native,native-jit,rust-poll,rust,both-poll,both --out out/native/control32
node wasmtime/run.mjs requests --cases mixed --concurrency 8 --rounds 2 --steady \
  --targets javascript,node-wasm,native,native-jit,rust-poll --out out/native/steady8
node wasmtime/run.mjs requests --cases local,cart,checkout --concurrency 8 --rounds 2 \
  --targets native,rust-poll,both-poll --out out/native/controlroutes8

node native/report.mjs --out out/native/report \
  out/native/mix8/requests.json out/native/mix32/requests.json \
  out/native/delay32/requests.json out/native/routes8/requests.json \
  out/native/reordered8/requests.json out/native/pretty8/requests.json \
  out/native/control8/requests.json out/native/control32/requests.json \
  out/native/steady8/requests.json out/native/controlroutes8/requests.json
```

The `requests` command reuses the last binaries. Rebuild after changing any application or host input. The original production runs preceded launch instrumentation, so their `ready_ms` cells are empty. The report verifies all expected process combinations, per-process batch medians and read counts before writing CSVs. Each JSON file also includes the host versions and options used for that run.
