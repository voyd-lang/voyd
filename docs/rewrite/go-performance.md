# Go and Voyd on the mixed server workload

[Go service](../../apps/benchmarks/go/requests) · [Voyd service](../../apps/benchmarks/voyd/requests.voyd) · [Process observations](go-http.csv) · [Batch timings](go-batches.csv)

## Findings

**Voyd AOT and Go with one scheduler slot delivered similar throughput and CPU cost.** Compared with Go at 8 and 32 connections, AOT throughput was 0.4% and 1.9% higher, p95 was 9% and 25% lower, and peak RSS was 49% and 44% lower. Server CPU time per request was 2.4% and 0.9% higher. Throughput ranges across the six processes overlap at both connection counts. At 32 they span 85,574–89,765 req/s for AOT and 84,350–86,840 for Go. At this level of variation, treat the throughput result as parity.

With a 2 ms timer added to the upstream handler, Go with one slot led AOT by 1.4% on throughput, and p95 differed by 31 µs. Go's default scheduler delivered the lowest p95 in the main delayed run, at substantially higher CPU cost. Only a quarter of requests incur this delay. These are end-to-end single-server loopback results. They include differences in networking libraries, handler scheduling, JSON processing and memory management. They cannot isolate compiler performance or establish multicore scaling under a different client, OS, network or workload.

### Eight connections

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 82,951 | 180 | 305 | 12.50 | 7.95 |
| Voyd JIT | 82,948 | 180 | 306 | 12.52 | 16.65 |
| Go P=1 | 82,646 | 198 | 329 | 12.21 | 15.66 |
| Go default (36) | 43,770 | 433 | 574 | 127.93 | 23.19 |
| JavaScript | 78,085 | 196 | 304 | 14.26 | 103.20 |
| Voyd on Node | 69,159 | 216 | 334 | 16.39 | 155.27 |
| Rust | 68,302 | 236 | 270 | 14.27 | 4.63 |

### 32 connections

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 86,516 | 637 | 1,003 | 11.96 | 9.08 |
| Voyd JIT | 85,620 | 649 | 1,022 | 12.22 | 17.66 |
| Go P=1 | 84,934 | 846 | 1,069 | 11.85 | 16.21 |
| Go default (36) | 45,162 | 1,792 | 2,473 | 221.33 | 28.79 |
| JavaScript | 80,672 | 798 | 1,143 | 13.76 | 100.23 |
| Voyd on Node | 74,615 | 811 | 1,135 | 15.84 | 161.51 |
| Rust | 80,977 | 728 | 1,049 | 12.29 | 5.74 |

### 32 connections with 2 ms upstream delay

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 41,747 | 3,027 | 3,325 | 16.39 | 10.02 |
| Voyd JIT | 41,925 | 3,004 | 3,335 | 16.28 | 18.77 |
| Go P=1 | 42,347 | 2,996 | 3,391 | 16.26 | 16.41 |
| Go default (36) | 42,604 | 2,578 | 2,989 | 193.29 | 28.23 |
| JavaScript | 42,311 | 2,967 | 3,285 | 16.84 | 110.73 |
| Voyd on Node | 41,897 | 2,859 | 3,314 | 18.55 | 152.99 |
| Rust | 43,450 | 2,760 | 3,302 | 13.29 | 6.21 |

### Scheduler sensitivity

`GOMAXPROCS` limits parallel execution of Go code. It does not pin a process to a CPU. The original six-language suite sets it to one, which is also the closest comparison to a single Voyd instance with a current-thread Tokio runtime and separate file workers. On this 36-logical-CPU machine, letting Go choose its default produced markedly worse throughput for these short loopback requests and much higher process CPU. I varied that setting alone using the same server binary, with an AOT control in each round. These measurements show that scheduler configuration matters. The cause of the high CPU usage would require a separate profile.

Go with four slots matched the one-slot throughput at 32 connections with lower p95 and substantially higher CPU cost. At eight connections the one-slot setting led the other Go settings. The delayed follow-up uses just two processes per setting, so small differences have high uncertainty.

#### Eight connections, four rounds

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 83,970 | 176 | 300 | 12.44 | 7.99 |
| Go P=1 | 81,252 | 199 | 315 | 12.19 | 15.83 |
| Go P=2 | 62,348 | 239 | 278 | 26.19 | 16.70 |
| Go P=4 | 60,730 | 238 | 275 | 39.25 | 18.20 |
| Go P=8 | 61,272 | 234 | 315 | 64.47 | 19.45 |
| Go P=16 | 56,352 | 274 | 426 | 78.65 | 20.68 |

#### 32 connections, four rounds

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 86,539 | 640 | 997 | 12.08 | 9.09 |
| Go P=1 | 85,201 | 843 | 1,059 | 11.84 | 16.18 |
| Go P=2 | 75,788 | 816 | 1,027 | 23.51 | 17.03 |
| Go P=4 | 85,111 | 721 | 909 | 43.39 | 18.18 |
| Go P=8 | 78,702 | 777 | 1,171 | 75.20 | 20.06 |
| Go P=16 | 51,698 | 1,621 | 2,187 | 149.10 | 22.59 |

#### 32 connections and 2 ms delay, two rounds

| Server | Req/s | p95 µs | p99 µs | CPU µs/req | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Voyd AOT | 42,273 | 2,900 | 3,339 | 15.52 | 10.20 |
| Go P=1 | 42,396 | 2,995 | 3,372 | 16.23 | 16.43 |
| Go P=2 | 42,880 | 2,866 | 3,325 | 26.71 | 17.10 |
| Go P=4 | 42,648 | 2,924 | 3,271 | 40.82 | 18.43 |
| Go P=8 | 42,544 | 3,017 | 3,386 | 67.40 | 20.24 |
| Go P=16 | 43,527 | 2,534 | 2,914 | 159.10 | 22.81 |

In total the main study and follow-up checked 24,775,224 replies from 172 processes, including 20,640,000 timed requests. All server-side counts matched. The earlier [native data](native-http.csv) was regenerated after correcting CSV column alignment for implementations whose JSON counters began with `file`. The change only swaps two count columns in 86 rows. Timings and the original named checks are unchanged.

## Same inputs, independent implementations

The seven routes and 20-request mix are unchanged from the [production host benchmark](native-performance.md#measurement-details). A quarter of the mix contacts a separate HTTP service. Ten percent performs a one-byte positional read against a warm file. Forty percent accepts JSON, including detailed carts with twelve lines. The same four client workers drive HTTP/1.1 keep-alive connections with one outstanding request per connection. All programs receive the same payload bytes, rates file and upstream service.

The Go implementation uses the standard library. A shared transport pools outbound connections. The server reads and validates account responses, checks the requested ID and counts successful reads. A typed JSON decoder rejects unknown fields, checks required values including zero, and enforces the same 1 MiB body limit. Requests validate customer and zone before lookup. A checkout looks up the account before pricing and checking stock. Signal-triggered snapshots keep accounting off the HTTP path.

Each process completes 42 preflight checks, 24,000 warmups and five 24,000-request samples. Each batch ends before the client verifies every response status, JSON content type and decoded body. The runner independently checks 21,602 in-memory, 14,402 file and 36,008 remote reads per process. Reported throughput and p95 are medians of batch observations inside each process, then medians across processes. CPU is server user plus system time after warmup through verification per timed request. Peak RSS is the lifetime high-water mark including startup. The load clients, builds and upstream service are excluded. A round uses a fresh process per target, reversing order every other round.

## Reproduction

Bunny, Apple M5 Ultra, Darwin 27.3.0 arm64, Go 1.27.5, Node 26.15.1, V8 14.6.202.34-node.59, Wasmtime 51.0.0 and Rust 1.99.1. The main comparison ran at `add01a0c`. The scheduler check and the report used `adaa9760` with the same binaries. See the [requirements](../../apps/benchmarks/README.md#native-server-target). From a checkout with workspaces installed, run these commands sequentially.

```sh
cd apps/benchmarks
targets=javascript,node-wasm,native,go,go-default,native-jit,rust
node wasmtime/run.mjs native --quick --targets "$targets" --out out/go/verified
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 8 --rounds 6 --out out/go/mix8
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 32 --rounds 6 --out out/go/mix32
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 32 --upstream-ms 2 --rounds 4 --out out/go/delay32
targets=go,go-2,go-4,go-8,go-16,native
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 8 --rounds 4 --out out/go/sched8
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 32 --rounds 4 --out out/go/sched32
node wasmtime/run.mjs requests --cases mixed --targets "$targets" --concurrency 32 --upstream-ms 2 --rounds 2 --out out/go/sched-delay32
node native/report.mjs out/go/{mix8,mix32,delay32,sched8,sched32,sched-delay32}/requests.json --out out/go/report
```
