# Voyd on Wasmtime and V8 on Bunny

The HTTP results here describe the original seven-route experiment. See [the native target measurements](native-performance.md) for the general-purpose host, standalone AOT and JIT executables and a comparison with a precompiled Node app.

**On mixed HTTP, Voyd on Wasmtime with deferred reference counting served 79,045 requests/s at eight connections and 89,885 at 32.** That is 2% and 13% above JavaScript. At eight connections it also had 25% worse p95, while at 32 connections it improved p95 by 7%. Optimized Voyd on Node stayed within 10% of JS on both metrics at both loads. On the renderer, optimized Voyd on Node reached about 120 fps, JavaScript 57 fps and Voyd on Wasmtime 54 fps.

Keep V8 for the existing product. The strongest case for a native host here is concurrent HTTP or embedding without JavaScript. Test the native host with production-equivalent scheduling, disconnects, routing, grant checks, error behavior and realistic upstream delays before considering a shipping backend. A production raw JSON generator is a lower priority. The packed control already competes with it. For compute-heavy code, first reduce the number of escaping records and suspension allocations, then profile the remaining arithmetic and checks in Cranelift.

Measurements on 24 December 2026 used Bunny, an Apple M5 Ultra, arm64 Darwin 27.3.0, Node 26.15.1 with V8 14.6.202.34-node.59, Wasmtime 51.0.0 with Cranelift, Rust 1.99.1, Swift 6.4.2, Go 1.27.5 and OpenJDK 21.0.13.1. These are single-machine, local loopback and in-process measurements. Small differences are sensitive to process placement and scheduling.

## 1. Same Voyd module on two engines

The [engine probes](../../apps/benchmarks/wasmtime/kernels.voyd) use the same release binaries, scalar entry points and small guest-side adapters on both engines. The driver alternates `n` and `n + 1`, checks batch sums against independent formulas and checks the argument sequence at every host suspension. Each cell is the median of four fresh processes. Each process takes the median of the last eight of twelve batches. [Batch timings, memory and startup observations](wasmtime-kernels.csv) include the discarded batches.

| Work per call | V8 | Wasmtime copying | Wasmtime DRC | Wasmtime null |
| --- | ---: | ---: | ---: | ---: |
| Scalar entry, ns | 3.8 | 13.3 | 13.3 | 13.3 |
| Update an immutable point 4,096 times, µs | 11.73 | 12.91 | 12.90 | 12.91 |
| Build and sum 2,048 integers, µs | 6.57 | 26.67 | 29.76 | 27.86 |
| Build and traverse 1,024 points, µs | 7.57 | 44.56 | 122.51 | 44.05 |
| 128 local tail effects, µs | 5.98 | 13.13 | 104.97 | 14.68 |
| 64 host suspensions and replies, µs | 2.72 | 5.60 | 41.13 | 6.22 |
| Flat JSON → Voyd → response bytes, µs | 0.26 | 0.78 | 1.10 | 0.75 |
| Twelve-line JSON → Voyd → response bytes, µs | 0.76 | 2.63 | 4.41 | 2.53 |

The scalar row includes the host loop and the engine's optimizations of it. It cannot establish a universal crossing cost. The last two rows copy input bytes, run the generated codecs and real price handlers, copy the response and compare every byte against the client oracle. They include distinct JS and Rust driver costs. They exclude HTTP and the Node SDK's request machinery.

The point recurrence exposed a compiler error before timing. Updating an early scalarized field could overwrite an input of a later field. [The emitter](../../packages/compiler/src/codegen/function.ts) now snapshots multivalue assignments. The benchmark and an existing compiler regression fixture check old-value reads.

Deferred reference counting (DRC) costs much more in reference-heavy loops. Disabling reclamation leaves most of the copying collector's cost in place. It still pays for allocation, layout, checks and generated instructions, and carries different barriers. This experiment cannot attribute that residual cost to one mechanism. Scalarized records come relatively close to V8 on this machine.

## 2. Native HTTP host

The [host](../../apps/benchmarks/wasmtime/src/http.rs) uses Hyper HTTP/1, a single Tokio application thread, up to four blocking file workers, positional reads, a pooled HTTP client and one Wasmtime store. A separate upstream serves per-customer JSON. The [Rust control](../../apps/benchmarks/wasmtime/src/pricing.rs) shares the native transport and account sources. The [Voyd application](../../apps/benchmarks/voyd/requests.voyd) owns catalog construction, validation, pricing, effect calls and replies. Native execution does not call into JS. The client, upstream and build tools use Node. The two Node targets use the existing JavaScript and optimized Voyd servers.

This is an experimental native embedding for a fixed fixture. The build reads the compiler's request plans, runs the fixture's deterministic registration and generates a companion module. Wasmtime executes registration again, checks each route site and closure target and retains the actual guest captures. A table roots suspended tokens. The host releases the store while waiting and cancels abandoned tokens on disconnect. Tests include out-of-order resumption, cancellation, recovery, integer boundaries, malformed and truncated data, escaped fields and a decimal exponent fallback.

The benchmark assumes these seven paths, their inputs and the three known account effects. It does not implement the full SDK's dynamic routing, arbitrary grants, task groups, error diagnostics or general JSON type system. The SDK and CLI retain their usual runtime. The measured response and I/O contract is the [existing oracle](../../apps/benchmarks/requests/cases.mjs). Matching it does not prove equivalent behavior for every possible HTTP input.

### Mixed traffic

Four client workers keep either eight or 32 total connections open. A repeating 20-request mix contains 25% local pricing, 15% memory effects, 10% positional file reads, 10% upstream calls, 10% flat POSTs, 15% cart POSTs and 15% checkout POSTs with an upstream call. No artificial delay is added. Every process runs 42 mixed preflight cases, 24,000 warmups, then five batches of 24,000. The client prepares inputs and validates outputs outside timing. Completed account reads must match the oracle.

| Stack | Req/s at 8 | p95 µs at 8 | CPU µs/req at 8 | Peak MiB at 8 | Req/s at 32 | p95 µs at 32 | CPU µs/req at 32 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node JS | 77,567 | 195 | 14.22 | 102.4 | 79,387 | 807 | 13.91 |
| Node Voyd | 71,424 | 203 | 15.55 | 369.8 | 73,958 | 815 | 15.24 |
| Rust control | 67,696 | 234 | 14.31 | 4.7 | 81,947 | 736 | 12.15 |
| Wasmtime copying, packed | 70,190 | 223 | 14.21 | 15.9 | 82,959 | 716 | 12.30 |
| Wasmtime copying, generated | 70,612 | 235 | 14.22 | 15.8 | 83,969 | 719 | 12.29 |
| Wasmtime DRC, generated | 79,045 | 245 | 12.96 | 15.8 | 89,885 | 754 | 11.68 |

The [HTTP observations](wasmtime-http.csv) cover 232 fresh processes and 33,413,952 verified responses including preflight and warmup across all workloads. Table values are medians of process medians, calculated for compact bodies. Eight connections combine four all-variant passes, two endpoint-suite passes and four repeat passes. At 32 there were four passes. Order alternates within each set. DRC's initial four-pass result of 82.3k at 227 µs became 78.2k at 246 µs in the repeat. This makes the small lead at eight connections uncertain. At 32 every DRC pass beat every JS pass on throughput. At that load the copying collector gave the lowest median p95 among the native guests.

CPU is the server process user plus system time per timed request between two snapshots, including gaps between batches and the server's own file workers. Client and upstream CPU are separate. Peak RSS is process lifetime including compilation. The Node SDK compiles source in the server while the native host receives prebuilt Wasm. Node counters were enabled for the last six of the ten compact eight-connection measurements. V8 reported about 10.4 kB allocated per request in JS and 14.5 kB in Voyd on Node. Process RSS should not be read as steady-state guest memory.

DRC wins the mixed throughput comparison despite losing several isolated probes. One possible explanation is how much work the event loop batches before it yields to sockets. No scheduling trace here identifies that cause. The change with concurrency and the Rust control both argue against extrapolating a guest-only speedup from these HTTP numbers.

### Where the mixed result comes from

Each cell gives thousands of requests/s and p95 in µs. These are two passes in opposite orders per endpoint, so use them for attribution. Packed uses host Serde and bulk transfer. Both generated codecs run in the copying and DRC columns.

| Endpoint | Node JS | Node Voyd | Rust | Packed | Copying | DRC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local | 123.2 / 141 | 97.5 / 158 | 131.6 / 105 | 137.0 / 107 | 126.1 / 110 | 132.7 / 111 |
| Memory effect | 125.1 / 142 | 107.4 / 157 | 127.9 / 105 | 131.9 / 110 | 126.1 / 110 | 114.8 / 124 |
| File | 79.6 / 183 | 78.4 / 181 | 74.8 / 172 | 73.3 / 183 | 74.2 / 184 | 67.4 / 200 |
| Upstream | 54.5 / 238 | 49.6 / 209 | 54.7 / 216 | 59.9 / 217 | 57.2 / 219 | 62.2 / 228 |
| Flat JSON | 107.0 / 153 | 110.5 / 113 | 130.4 / 107 | 127.4 / 111 | 122.6 / 112 | 123.2 / 116 |
| Cart | 98.2 / 167 | 97.7 / 144 | 131.9 / 110 | 119.8 / 120 | 115.1 / 118 | 100.5 / 132 |
| Checkout | 47.1 / 247 | 43.5 / 244 | 57.4 / 222 | 63.9 / 214 | 63.1 / 216 | 56.5 / 228 |

A native listener can help JSON-heavy or checkout services even when V8 wins the in-process guest comparison. File dispatch and upstream scheduling behave differently. The native Rust control also trails some guest configurations on mixed traffic. Treat the numbers as properties of the full client/server pipeline. The results do not show that compiling Rust to machine code intrinsically slows pricing.

## 3. Generated codecs, transfer and collection

[The generator](../../apps/benchmarks/wasmtime/codecs.mjs) specializes required integer keys and a bounded array of integer records. It copies up to 1 MiB of raw input into linear memory once, supports whitespace and arbitrary field order and rejects incomplete, repeated, overflowing or unrecognized tokens on the fast path. Unsupported input returns to the validating host parser **before** dispatch. The adapter builds the normal typed WasmGC values so checkout can suspend after parsing. Scalar response fields become either lanes for Serde or UTF-8 copied out of scratch. No scratch reference survives suspension.

| Copying collector variant | Flat replay, ns | Cart replay, ns | Mixed req/s | Mixed p95, µs |
| --- | ---: | ---: | ---: | ---: |
| Serde, call per row | 661 | 2,635 | 70,501 | 221 |
| Serde, packed rows | 666 | 2,472 | 70,147 | 225 |
| Generated input, Serde output | 668 | 2,509 | 70,423 | 224 |
| Packed input, generated output | 771 | 2,573 | 71,373 | 224 |
| Generated input and output | 777 | 2,634 | 70,612 | 231 |

These HTTP rows use the four all-variant passes only. Packing saved about 163 ns per detailed in-process request. Only 30% of the mix contains lines. At this mix, that saving alone is about 49 ns per request against a native server CPU cost around 14 µs. The generated parser essentially tied Serde plus packing. Formatting replies in Wasm cost around 100 ns extra. With reordered and pretty JSON the generated pair served 71.1k and 70.4k mixed requests/s, against 69.9k and 69.1k packed. The two-pass differences are too small to choose a universal winner. All valid posted benchmark bodies hit the generated decoder in decoder-enabled runs, including business errors. Only the three malformed probes fell back in each mixed process.

In the all-variant mix, the null collector handled 69,884 req/s with 226 µs p95, reached 79.8 MiB peak process RSS and grew its GC capacity to 128 MiB. The copying and DRC configurations ended at 128 KiB of GC capacity. Capacity is not a measure of bytes allocated. These processes are short enough for the null collector, which never reclaims garbage. There is no evidence here that removing collection would close the latency gap.

### Payload and startup

The optimized HTTP application was 82,462 bytes. Its companion module including both codecs was 4,297 bytes. On this machine their combined serialized native code sizes were 273,936 bytes with copying and 290,584 bytes with DRC. Median compile times were 24.5 and 29.2 ms. Loading freshly compiled in-memory artifacts took about 0.24 ms, followed by 0.12–0.13 ms for instantiation and registration. These exclude engine construction, disk reads, networking and Voyd compilation. The native benchmark executable including Cranelift was 11,186,704 bytes in the final build. Its presence matters for deployment.

The ray guest was 39,748 bytes by default and 35,893 optimized, with a further 253-byte adapter for the engine comparison. Copying collector machine code for the optimized pair occupied 170,168 bytes. For other languages see the [application size comparison](request-performance.md#output-sizes) and its runtime accounting.

## Raytracer

[The full implementation](../../apps/benchmarks/voyd/ray.voyd) uses immutable `Vec` records, ordinary functions, recursive tracing, nested range loops and a `ByteBuffer`. The scene is deliberately fixed. Three explicit sphere tests, a numeric miss sentinel and some positional arguments favor compact benchmark code over a reusable scene API. JS uses a [Vec class, fused vector helpers and a typed pixel array](../../apps/benchmarks/javascript/ray.mjs).

Every measured implementation rendered 320 × 180 with four samples per pixel, reflection depth two and alternating camera positions. The harness checks **every frame**, including warmup, against the two original SHA-256 digests outside timing. The timings include rendering and pixel production. Extraction, disk I/O, hashing and PNG encoding are excluded. Each main run warmed 60 frames and measured 60. [Per-frame samples](wasmtime-ray.csv) include both orders.

| Implementation | First pass fps | Reverse pass fps |
| --- | ---: | ---: |
| Rust | 208.21 | 208.35 |
| Go | 190.55 | 190.52 |
| Swift | 149.37 | 148.64 |
| Java | 139.65 | 135.78 |
| Voyd optimized on Node | 120.30 | 120.19 |
| JavaScript on Node | 58.55 | 56.34 |
| Voyd on Wasmtime DRC | 54.58 | 54.53 |
| Voyd on Wasmtime copying | 54.29 | 54.25 |
| Voyd on Wasmtime null | 54.19 | 54.20 |

The Wasmtime comparisons used the same optimized guest as a separate V8 adapter control, which scored 120.37 and 120.05 fps. With the same Voyd program and engine-independent adapter the gap survives. Changing collectors moved the Wasmtime time by less than 1%.

### Why Voyd can win on V8

The optimized Wasm signature of `trace` takes six `f64` coordinates and one `i32` depth, then returns three `f64` values. Without scalarization it accepts two `eqref` values and depth, then returns an `eqref`. This turns many short-lived vectors into ordinary scalar math, including across recursive calls.

A separate diagnostic used 10 warmup and 12 timed frames and sampled the change in V8's `total_allocated_bytes` around each render. These are approximate process heap allocations, excluding external backing stores and work after `render` returns. They are neither live heap size nor per-type counts. Instrumented times are separate from the table above.

| Build | Median ms/frame | V8 allocated MB/frame |
| --- | ---: | ---: |
| Voyd default | 527.88 | 5,876.66 |
| Voyd optimized with aggregate planning disabled | 111.81 | 699.44 |
| JavaScript | 17.88 | 204.86 |
| Voyd optimized | 8.33 | 0.67 |

Disabling only [aggregate planning](../../packages/compiler/src/codegen/aggregates.ts) made this program 13.4× slower. Uninstrumented short controls took 527.20 ms default and 8.33 ms optimized. The same ablation with Wasmtime copying and the short protocol slowed rendering from 19.09 to 619.75 ms per frame, a 32.5× difference. This isolates a large contribution from the current compiler. It does not establish how a historical pre-rewrite build behaved or predict other JS implementations.

## Reproduction

Follow the [toolchain and build steps](../../apps/benchmarks/README.md#wasmtime-experiments) with Node 26 on PATH. The benchmark implementation is `def37e9c` and includes compiler fix `f8953a2e`. The main renderer runs used that same source before the local compiler commit. The native driver was extended between runs to add counters and replay, with the same release guest, route logic and codec variants. The repeat used the final native driver.

```sh
runner=apps/benchmarks/wasmtime/run.mjs
out=apps/benchmarks/out/wasmtime
targets=javascript,voyd,rust,packed,both,drc
node "$runner" build
node "$runner" verify
node "$runner" kernels --rounds 4
node "$runner" ray --rounds 2
node "$runner" memory
node "$runner" requests --rounds 4 --out "$out/mixed"
node "$runner" requests --rounds 2 --cases mixed,local,effect,file,upstream,json,cart,checkout --targets "$targets" --out "$out/endpoints"
for format in reordered pretty; do
  node "$runner" requests --rounds 2 --cases mixed,cart --json-format "$format" --targets "$targets" --out "$out/$format"
done
node "$runner" requests --rounds 4 --targets "$targets" --out "$out/repeat"
node "$runner" requests --rounds 4 --concurrency 32 --targets "$targets" --out "$out/c32"
npm run bench -- --workload ray --steady --out "$out/ray-forward"
npm run bench -- --workload ray --steady --languages go,java,swift,rust,javascript,voyd --out "$out/ray-reverse"
```

The optional aggregate ablation used a process-local module loader hook during compilation only. To reproduce it in a disposable checkout, disable just the `this.aggregates = planAggregates(...)` assignment in `packages/compiler/src/codegen/plan.ts`. Build the benchmark and save `apps/benchmarks/build/wasmtime/guest/ray.wasm` as `noaggregate.wasm` in the same directory. Restore the compiler, rebuild, then run `node "$runner" memory --targets javascript,ray,noaggregate,ray-default`. The normal build has no flag to turn off this individual pass. For the Wasmtime control, give the native driver a separate directory containing the selected module as `ray.wasm` and the usual `ray-bridge.wasm`. Run the common `runner/ray.mjs` checker with `args: ["engine", directory, "copying"]`, 10 warmup and 12 sample frames.

### Verification

The locked release build, Clippy with warnings denied, the codec and disconnect checks, all quick modes and the full measured comparisons passed. Workspace checks, build, `npm test`, performance tests and the three opt-in rewrite budgets passed. The portable Wasmtime suite passed 263 cases each in default and optimized builds, plus native adapter, resumption, cancellation and panic checks with stack switching and Wasm exceptions disabled. The refreshed global `vt` and `voyd` commands passed a consumer smoke test including 48 concurrent POSTs per mode.
