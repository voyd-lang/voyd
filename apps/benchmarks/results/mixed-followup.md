# Mixed HTTP follow-up

These historical measurements include the four-row writer. The [controlled comparison](batching.md) explains why it was later removed.

On 2026-12-25 we rebuilt the native AOT server with reservation, compact records, direct JSON decoding and four-row writers. The text experiment from the [original comparison](compiler-and-http.md) is removed. The server executable and Wasm hashes matched across two builds of the retained changes.

The mixed workload was slower in all 12 pairs at eight connections with an immediate loopback upstream. Median throughput fell 2.6% on seed 73 and 2.8% on seed 197. At 32 connections throughput rose 0.6% and p95 latency increased by 54 µs. The additional scheduling experiments below all had adverse effects under other loads. The production scheduler is unchanged.

## Baseline and retained changes

The baseline is the saved application before the five experiments, including the earlier std and benchmark redesigns. Both sides use the same benchmark application from the working tree. The isolated production commit is `e6a3c095`. The checkout also contains ongoing work outside that commit. Use the artifact hashes in [the data](mixed-followup.json) to identify the measured builds.

| Condition | Pairs | Baseline req/s | Retained req/s | Change | p95 µs, before → after | Server CPU µs/req, before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed 8, seed 73 | 6 | 83,314 | 81,153 | -2.6% | 194.6 → 203.5 | 12.440 → 12.725 |
| Mixed 8, seed 197 | 6 | 84,739 | 82,341 | -2.8% | 188.2 → 199.8 | 12.247 → 12.552 |
| Mixed 32 | 4 | 91,886 | 92,437 | +0.6% | 630.6 → 684.1 | 11.324 → 11.265 |
| Cart 8 | 4 | 95,396 | 114,821 | +20.4% | 141.1 → 128.8 | 10.466 → 8.680 |
| Delayed 8 | 2 | 11,437 | 11,515 | +0.7% | 2708.1 → 2718.3 | 40.363 → 38.045 |
| Delayed 32 | 2 | 44,320 | 43,770 | -1.2% | 2885.3 → 2889.5 | 14.769 → 14.522 |
| Paced 32 | 2 | 19,942 | 19,945 | +0.0% | 3934.9 → 3910.3 | 32.129 → 30.244 |

Each cell is the median across fresh processes, pooled over five 24,000-request batches per process after 24,000 warmups. Within a pair, one process ran at a time. The order alternated between pairs. Seed 197 started in reverse order. The [load generator](../runner/server.mjs) verified statuses, receipts and memory, file and upstream counts. No changes to the server workload, clients, request bytes, pricing, file reads or network calls were used to recover throughput.

Four local Node workers keep eight or 32 HTTP/1.1 connections open. The [mix](../requests/cases.mjs) has 40% POST requests, 25% upstream calls and 10% reads from a file warm in the OS cache. The 15% checkout requests count toward both POST and upstream totals. Delayed runs add a 2 ms timer at the upstream. The paced run schedules 20,000 requests/s and counts dispatch lag in latency. CPU includes server helper threads and excludes clients and the upstream. The Apple M5 Ultra runs all of them on macOS arm64 with Node 26.15.1 and Wasmtime 51.0.0. This measures one machine on loopback without TLS or a database.

## Where the time went

On seed 73, median user CPU per request fell from 5.63 to 4.97 µs, while kernel CPU rose from 6.84 to 7.75 µs. On seed 197, user CPU fell from 5.61 to 4.91 µs and kernel CPU rose from 6.63 to 7.65 µs. The increase in kernel work outweighed the user CPU savings in both runs. The medians for user, kernel and total CPU are independent.

In a separate four-round comparison at eight connections, the baseline delivered 83,222 req/s. Reservation and compact records alone delivered 83,804, the four retained changes 81,968 and all five experiments 81,631. Removing the text change alone did little to close the gap.

We also held the compact record layout fixed and compared the generic body parser and single-row writers against direct decoding and batching. These probes were separate from the uninstrumented timings above.

- The socket trace saw one completed client read and one vectored response write per request on both paths. Time in read polls rose from 2.14 to 2.46 µs per request and write polls from 2.73 to 3.08 µs. These are wall times inside the server-side socket wrapper, including pending polls. A poll can complete in userspace.
- macOS process counters showed 125,087 → 108,584 retired instructions per request at eight connections. Unix system calls rose from 3.19 to 3.27 per request. Tokio worker parks rose from 36 to 81 per 1,000 requests. A park is a scheduler event and can return immediately.
- At 32 connections both builds made 3.01 Unix system calls per request and the park count was below one per 1,000. The faster decoder and writers delivered 3.4% more throughput in that instrumented comparison.

These observations point to an interaction between faster request handling, socket readiness and scheduling on loopback. They do not identify a single kernel function or establish what happens on another OS or a separate network.

## Changes we rejected

- Polling I/O after each scheduled Tokio task raised throughput at eight connections. At 32 it pushed p95 from 701 µs to 1,395 µs against the retained build. Checkout p95 exceeded 2 ms.
- One local Tokio task per connection increased throughput at 128 connections but pushed p95 from 2.34 to 6.52 ms. Limiting the reactor to one or two events per tick lowered p95 at eight connections and lost throughput at 32 and 128.
- Flattening response writes, decoding URL fields into callback lanes, serializing projected results directly and deferring the child-task queue did not produce a repeatable improvement in the mixed case. None of these prototypes shipped.

## Reproduction

Use the same Node and compiler toolchains, build from the repository root and save the release executable and application Wasm for each source state. Run each server separately. The primary comparison uses the standard native profile, seed 73 unless marked, compact JSON and the following settings.

```sh
node apps/benchmarks/wasmtime/run.mjs native --targets native --cases mixed --seed 73 --rounds 6 --out apps/benchmarks/out/followup/seed73
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases mixed --seed 197 --rounds 6 --out apps/benchmarks/out/followup/seed197
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases mixed --seed 73 --concurrency 32 --rounds 4 --out apps/benchmarks/out/followup/mixed32
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases cart --seed 73 --rounds 4 --out apps/benchmarks/out/followup/cart
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases mixed --seed 73 --upstream-ms 2 --rounds 2 --out apps/benchmarks/out/followup/delayed8
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases mixed --seed 73 --concurrency 32 --upstream-ms 2 --rounds 2 --out apps/benchmarks/out/followup/delayed32
node apps/benchmarks/wasmtime/run.mjs requests --targets native --cases mixed --seed 73 --concurrency 32 --upstream-ms 2 --rate 20000 --rounds 2 --out apps/benchmarks/out/followup/paced32
```

The paired run used the same client functions while alternating the saved executable paths. The raw archive contains the paired driver and each process result, including per-route latency percentiles.
