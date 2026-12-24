# Release performance on Bunny

**The production release build met the scalar target in both orders.** The typed server is the [existing application](../../apps/benchmarks/voyd/server.voyd). It still registers ordinary closures, captures the product catalog and returns typed JSON responses. The compiler has no rules specific to this application's routes, schema or formulas. All pricing and catalog access run in Wasm. The public SDK and `voyd serve server.voyd -o` use the same compiler and listener.

The [original investigation](server-performance.md) proposed a prototype. This follow-up measures the five production changes in [the decision record](decisions.md#release-optimization). The [six-language comparison](../../apps/benchmarks/README.md#measured-example) also measures the raytracer.

## HTTP results

The target was set before tuning. In each order the release build should achieve **at least 90% of scalar throughput and p95 at most 110% of scalar p95**. The fixed scalar target uses the compiler at `d70e4a0c`. To check whether compiler improvements move the target, the identical prototype is also compiled at `bdf5db9f`.

| Implementation | Forward req/s | Reverse req/s | Forward p95 ms | Reverse p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Previous Voyd SDK | 46,509 | 46,605 | 0.3001 | 0.2970 |
| Original scalar prototype | 99,417 | 100,048 | 0.1591 | 0.1582 |
| **Voyd release SDK** | **98,394** | **101,749** | **0.1532** | **0.1532** |
| Rebuilt scalar prototype | 101,346 | 101,058 | 0.1510 | 0.1538 |
| JavaScript | 109,038 | 110,934 | 0.1487 | 0.1492 |

The release SDK served **2.12× and 2.18×** as many requests per second as the previous SDK and lowered p95 by 49% and 48%. Throughput reached **99.0% and 101.7% of the fixed prototype**, with p95 3.7% and 3.2% lower. Against the rebuilt prototype, throughput reached **97.1% and 100.7%** and p95 was within 1.5% in both orders.

Voyd reached **90.2% and 91.7% of idiomatic JavaScript throughput** with 3.0% and 2.7% higher p95. This narrowly meets the earlier Node goal in this comparison. Node still leads, and normal variation can put an individual run outside that threshold.

The [per-process observations](release-http.csv) include all seven forward and seven reverse rounds, in execution order. Each number in the table is the median across the seven processes for one target in that order. A process reports the median of its five measured batch rates and the median of its five batch p95s. Latency is measured through the final response body. These are descriptive statistics for this setup, with no assertion that small differences are significant. Individual Voyd rates ranged from 97,087 to 104,988 requests/s, the fixed prototype from 95,359 to 106,045, and JavaScript from 102,646 to 113,706.

### What ran

- Bunny, Apple M5 Ultra, macOS arm64, Node 26.15.1 and V8 14.6.202.34-node.59. Each server uses one application worker. Four independent client workers drive eight persistent HTTP/1.1 connections over loopback, one outstanding request per connection. No other build, benchmark or test was launched alongside the timed runs.
- The [driver](../../apps/benchmarks/runner/client.mjs) mixes 20% product lookups and 80% twelve-line cart quotes against 512 products. Every process checks seven preflights, 24,000 warmup requests and five batches of 24,000 timed requests. The independent oracle checks status, JSON media type and every decoded field. That is 144,007 checks per process and 10,080,490 across the primary comparison.
- The two SDK runs use byte-identical application and launcher sources. The runner also checks that the [scalar adapter](../../apps/benchmarks/profile/node.mjs) is unchanged. It transforms a copy of the Voyd input in memory, passes scalar parameters to exported functions and reads fields with Wasm accessors. The regular application goes through the public web package. It retains stricter malformed-input handling, `nosniff`, UTF-8 content type, route precedence, cancellation and shutdown. The original Node application is a separate control. No target caches responses.
- The order is previous SDK, fixed scalar, release SDK, rebuilt scalar, JavaScript, then the reverse. Each entry runs in a new process. The baseline source was built separately from a Git archive. That archive has no `.git` metadata, so its revision is recorded here.

### Checks during tuning

An earlier three-round comparison reached 108–111k requests/s, but the reverse p95 missed the target by about three percentage points. The listener was explicitly resuming every incoming stream. For a request that has never been read, Node drains the stream after the response. Removing that redundant call saved about 280 allocated bytes per request in an isolated probe. Partially consumed streams are still resumed. A regression sends a 128 KiB GET body followed by another request on the same socket.

Grouping routes by segment count avoids searching unrelated routes and hashing an arbitrary URL when no literal can match. The final three-round check before committing produced 113,434 and 120,428 requests/s, with p95 of 0.151 and 0.139 ms. It is separate from the longer comparison above. Changing the response headers to an array did not give a consistent gain, so the listener retains the normal header writer.

## Where the time goes

| Server path | Thread µs/req | Process µs/req | Allocated B/req | GC time |
| --- | ---: | ---: | ---: | ---: |
| Unoptimized, general route | 20.70 | 23.14 | 43,204 | 4.05% |
| Release, forced general route | 20.19 | 22.48 | 38,343 | 4.18% |
| Release, automatic route | 10.17 | 10.37 | 5,235 | 0.54% |
| JavaScript | 9.20 | 9.43 | 5,186 | 1.34% |

These are arithmetic means across four equal batches of 24,000 after warmup. GC time divides summed event durations by summed elapsed time. The [counter probe](../../apps/benchmarks/profile/observe.mjs) uses request-start and response-finish events, per-thread and process CPU time, V8 total allocated bytes and GC events. This measures allocation traffic, including Node internals, without estimating live or native memory. The summary command prints medians for individual counters. For the table use the mean of each column in `out/profile/*-counters.json`.

The [general-path controls](../../apps/benchmarks/profile/variant.mjs) use the same listener, handler source, request checks and clients with immediate dispatch disabled in an isolated process. They give a combined estimate for the benefits of avoiding task creation and conversion. Compared with the optimized general path, automatic dispatch cut measured thread CPU by about 50% and allocations by 86%. The unoptimized comparison shows why changing emitted arithmetic alone would have missed the server target.

Separate inspector processes sampled 1,912 active Voyd ticks and 1,761 active JavaScript ticks. Node HTTP and streams accounted for **78.3% of Voyd and 79.3% of JavaScript**. The SDK listener accounted for 1.6%, routing and conversion for 6.3%, scalar invocation for 0.3%, Wasm and its wrappers for 2.7%. The JS application accounted for 8.0% on its own server. Some inlined work appears under a caller. These estimates are sensitive to profiling and attribution and do not explain every fraction of a microsecond.

### Isolating the hot calls

The [microbenchmark](../../apps/benchmarks/profile/micro.mjs) checks 256 inputs against both entries and the general response before timing. It alternates the measurement order, discards one warmup pass and reports the median of five passes of 16,384 calls. It excludes network and listener costs. Rows overlap and cannot be summed.

| Stage | Product µs | Quote µs | Quote B/call |
| --- | ---: | ---: | ---: |
| Unoptimized `$apply`, input already packed | 0.064 | 0.610 | 6,742 |
| Release `$apply`, input already packed | 0.032 | 0.108 | 133 |
| Checked scalar call, ready numeric inputs | 0.030 | 0.110 | 465 |
| Immediate route through finished JSON reply | 0.206 | 0.380 | 1,264 |
| General release route through finished JSON reply | 9.928 | 13.448 | 31,288 |

Calling `$apply` with ready inputs omits the expensive host work. On the quote, the generic bridge made 30 exported calls to pack arguments, one to execute, and 55 to unpack. The scalar entry takes one call with all inputs and outputs. A general empty request task alone measured 5.16 µs. This explains why exposing a faster primitive without selecting it automatically would leave a large gap.

## What changed and when it applies

1. **Execution.** Suspension analysis follows direct calls, trait witnesses and compatible closure calls. The host prepares a synchronous callback only for a verified instance and original capture vector. An effectful or suspending handler, a synchronous native adapter in the module, a body reader, a view or a custom conversion keeps the general request machinery. A socket with earlier asynchronous work stays on that path to preserve evaluation order.
2. **Data crossing the boundary.** A [versioned optional entry](abi.md#prepared-callbacks) accepts the capture vector and flat numeric inputs, calls the compiled closure once, and returns all scalar results. The SDK binds URL inputs and JSON projections by field path in declaration order. It falls back before execution on unsupported shapes, escapes, unusual query order, duplicate keys or invalid input. A panic or response failure never replays a handler. The original entry remains usable.
3. **Record storage.** Known constructors use immutable typed WasmGC fields. Reads check layout identity, including source order. Generic projections, structural narrowing, hidden fields, updates and host-created values retain their original behavior. Very wide types can trade binary size for speed.
4. **Aggregate lifetime.** Small nonescaping records can become scalar parameters, tuple locals and multivalue results. Values that escape to storage, a host, an indirect call or resumable code keep the ordinary representation. The analysis preserves argument order, checked arithmetic and source locations.
5. **Collections and traits.** Built-in numeric arrays can use native elements. A proven optional lookup or built-in iteration can avoid materializing intermediate wrappers. Known value witnesses become direct calls. The general paths remain for mutable or unresolved witnesses, custom iterators and escaping values.

These numbers describe a CPU-only GET workload. They do not establish equivalent performance on database calls, POST bodies, custom codecs, streaming, middleware, server rendering, or long-running asynchronous handlers. Improving the Wasm body alone offers little additional headroom on this service. The most useful next steps would be to measure the share of eligible requests in a mixed application, isolate the extra cost of the production HTTP contract, and measure typed body and response conversion separately before widening eligibility. To evaluate a potential lead over JavaScript, increase per-request work with a shared, checked benchmark and a fixed transport. The numeric renderer demonstrates a compute advantage but provides no HTTP evidence for such a lead.

## Reproduce

Use Node 26 and npm 11. From a local checkout that contains both revisions, run these commands in a fresh directory or worktree at `bdf5db9f`. Keep CPU-intensive jobs idle. The baseline directory is an independent build. Timings are intentionally outside the deterministic suite.

```sh
npm ci --include=optional
npm run build
base=$(mktemp -d)
git archive d70e4a0c | tar -x -C "$base"
(
  cd "$base"
  npm ci --include=optional
  node_modules/.bin/turbo run build --filter=@voyd-lang/sdk...
)
node apps/benchmarks/profile/matched.mjs --parity --rounds 7 --baseline "$base"
node apps/benchmarks/profile/run.mjs observe voyd javascript
node apps/benchmarks/profile/run.mjs counters control noopt
node apps/benchmarks/profile/summary.mjs voyd javascript
node apps/benchmarks/profile/micro.mjs
npm run bench -- --out apps/benchmarks/out/release-forward
npm run bench -- --languages go,java,swift,rust,javascript,voyd --out apps/benchmarks/out/release-reverse
```

`apps/benchmarks/out/profile/parity.json` contains individual batches, p50, p95, p99, throughput and process summaries. Running `--parity` without `--baseline` compares only the current SDK, rebuilt prototype and JavaScript. It defaults to three rounds. Keep generated profiles and build outputs local.

## Verification

- A separate HTTP probe sent 1,650 requests per configuration to the previous release, the current debug build and the current release. It varied integer and floating-point limits, booleans, escapes, malformed queries, route overlap, HEAD and POST. Status, body, content headers, `Allow`, error reports and callback counts matched across all three. Each ran 253 callbacks and reported 1,320 decoder rejections. The [permanent regressions](../../tests/integration/src/web.test.ts) also exercise cancellation, panics, pipelining, custom codecs and the single-execution guarantee.
- The main checkout passed `npm run check`, `npm run build`, `npm run test:uncached` and `npm test`. The uncached run reported 1,233 Vitest passes across its workspace and root invocations, plus 30 native library cases and the editor syntax check. The Vitest count includes separate source and built CLI runs. The frozen suite had 277 standard passes with three opt-ins skipped. All three passed under `npm run test:rewrite:measure`. The six original input checksums matched.
- `npm run test:perf` passed all 15 checks. A million direct, witness and callback tail calls each peaked at one live frame in the optimized probes. `npm run -w @voyd-lang/performance-tests check:binaryen` forced eight Binaryen heap resizes and validated and resumed ten WasmGC modules.
- Wasmtime 51 ran 263 import-free checks per build plus native adapter, cancellation, panic and resumption probes with stack switching and Wasm exceptions disabled. A separate compatibility probe ran a captured arithmetic callback twice in each of the four old/new module and JS host combinations. All answers agreed. A copied closure, an edited capture and a closure from another instance were ineligible for binding.
- `VOYD_BROWSER_TEST=1 npm run test:distributions` installed the packaged CLI, SDK and adapter in isolation and exercised the browser build. `npm run test:browser` passed the playground checks, Reading Room in both modes at desktop and mobile widths, and the Chromium integration case. Its three other cases are filtered by name and run in the standard suite.
- A separate clone at `bdf5db9f` passed `npm ci --include=optional`, `npm run release:check -- --all` and the Chromium distribution check. The release check forced a clean build, repeated the full uncached suite, packaged the VS Code extension and inspected the local distributions. The clone stayed clean. A Turbo affected-task dry run from `d70e4a0c` included the compiler, library, host, SDK, CLI and dependent test workspaces.
- The globally installed `voyd` and `vt` were exercised outside the repository with only the pinned Node interpreter. On the example server, `-o`, `--opt` and `--opt-level release` emitted identical Wasm with a scalar entry. HTTP checks covered valid and invalid numbers, HEAD, 404, 405, OpenAPI, error status and shutdown. The installed native runner passed all 86 tests in each build. Changing the first assertion in a temporary copy reported `13:3` and exit status 1.

See [the verification commands](verification.md) for setup, native and editor checks. The [status record](status.md) tracks the revision and local installation.
