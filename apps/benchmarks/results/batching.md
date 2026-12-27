# Should HTTP array writes be batched?

**Decision — remove four-row writes.** Batching helped the endpoints that always transfer arrays. With the representative mixed workload, single-row writes improved the eight-connection medians on two seeds. The 32-connection mix favored batching slightly. A 2 ms upstream delay brought both variants within 0.4% of each other at both concurrency levels. The narrower win did not justify keeping a second array transfer protocol in the compiler, ABI and two hosts.

## What we measured

On 2026-12-25 we compared single-row writes with the four-row optimization from `e6a3c095`. The working tree includes the same std and benchmark changes as the [previous investigation](mixed-followup.md). Array and Dict reservation, compact records and direct decoding are enabled in both modes. Text span optimization is off.

The [Voyd application](../voyd/requests.voyd) and optimized Wasm bytes were identical across the primary comparisons. Both native modes ran one Wasmtime AOT executable, with writer selection at route registration. On the JavaScript host a temporary Node loader selected the same two modes at binding time. Each server logged the mode for both applicable handlers before warmup. The client, accounts service and timed code had no mode switch. For a 12-line cart or checkout the batched path makes three calls from the host into Wasm and the single-row path makes twelve.

The [standard load generator](../runner/server.mjs) ran one fresh process at a time, alternating order within each series. Four client workers verified every status, content type and receipt. The runner checked completed lookup counts for every process. Each process handled preflight requests, 24,000 warmups and five timed batches of 24,000 requests. The results below are medians of per-process results. CPU is server user plus kernel time per timed request. The paired win count shows how often single-row writes had higher throughput. Changes use batching as the baseline. A negative throughput change favors batching.

The [mixed workload](../requests/cases.mjs) includes 25% upstream calls and 10% warm file reads. Cart and checkout each account for 15% of traffic. The sync control substitutes local work for the file and HTTP lookups. Delayed runs add 2 ms at the upstream. Paced traffic targets 20,000 requests/s with the same delay, so latency and CPU are more useful than throughput there. The seed is 73 unless specified. All processes share an Apple M5 Ultra on macOS arm64 with Node 26.15.1 and Wasmtime 51.0.0. Local scheduling and loopback costs can change the result on other machines.

## Same binary, native host

| Workload | Pairs won by single / total | Batched req/s | Single req/s | Change | p95 µs, batched → single | CPU µs/req, batched → single |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed 8, seed 73 | 5/6 | 80,590 | 82,703 | +2.6% | 206.7 → 202.7 | 12.819 → 12.527 |
| Cart 8 | 0/6 | 116,203 | 111,375 | -4.2% | 127.6 → 132.6 | 8.579 → 8.958 |
| Checkout 8 | 1/6 | 61,381 | 60,303 | -1.8% | 234.6 → 236.6 | 16.243 → 16.539 |
| Mixed 8, seed 197 | 3/6 | 80,886 | 82,570 | +2.1% | 206.3 → 203.6 | 12.778 → 12.544 |
| Mixed 32 | 2/4 | 92,434 | 91,863 | -0.6% | 693.2 → 691.6 | 11.271 → 11.338 |
| Sync 8 | 2/4 | 116,289 | 114,869 | -1.2% | 126.3 → 127.9 | 8.558 → 8.668 |
| Delayed 8 | 1/2 | 11,551 | 11,585 | +0.3% | 2740.5 → 2765.4 | 36.893 → 35.873 |
| Delayed 32 | 1/2 | 43,894 | 43,955 | +0.1% | 2894.3 → 2887.2 | 14.586 → 14.618 |
| Paced 32 | 1/2 | 19,947 | 19,943 | <0.1% | 3918.7 → 3832.6 | 29.213 → 27.648 |
| Sync 32 | 0/2 | 130,202 | 126,193 | -3.1% | 473.8 → 475.7 | 7.667 → 7.912 |

Batched writes saved about 0.6 µs of user CPU per native cart or checkout. At eight connections the mixed case saved about 0.15 µs of user CPU per request but spent 0.35–0.42 µs more in the kernel. This reproduces the direction of the [earlier socket measurements](mixed-followup.md). The size of the effect depends on scheduling. The mixed results were less consistent across pairs than the cart results.

## Same guest, Node host

| Workload | Pairs won by single / total | Batched req/s | Single req/s | Change | p95 µs, batched → single | CPU µs/req, batched → single |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed 8, seed 73 | 2/4 | 71,398 | 71,167 | -0.3% | 204.5 → 205.4 | 15.855 → 15.883 |
| Cart 8 | 1/4 | 100,120 | 98,765 | -1.4% | 152.8 → 143.9 | 10.317 → 10.445 |

## Uninstrumented native release builds

We rebuilt the compiler, generated the single-row HTTP guest and linked the simplified native host. The two release guests matched the corresponding build-time samples byte for byte. These checks include all changes from removing batching. They are independent of the temporary binding switch used above.

| Workload | Pairs won by single / total | Batched req/s | Single req/s | Change | p95 µs, batched → single | CPU µs/req, batched → single |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed 8, seed 73 | 3/4 | 79,980 | 81,862 | +2.4% | 209.5 → 206.3 | 12.913 → 12.650 |
| Mixed 32 | 0/4 | 93,100 | 92,256 | -0.9% | 680.8 → 684.7 | 11.188 → 11.286 |
| Cart 8 | 0/4 | 116,071 | 112,367 | -3.2% | 126.6 → 130.2 | 8.587 → 8.876 |
| Checkout 8 | 0/4 | 61,891 | 60,045 | -3.0% | 229.0 → 237.1 | 16.110 → 16.610 |
| Mixed 8, seed 197 | 4/4 | 80,266 | 82,653 | +3.0% | 207.5 → 201.8 | 12.872 → 12.523 |

Across the two seeds the single-row build won seven of eight pairs at eight connections. At 32 connections it lost all four pairs, as it did in the cart-only and checkout-only cases. We accepted those losses to favor the mixed case at moderate concurrency and keep one transfer path. This result does not guarantee the same trade-off with other networks or route weights.

For compatibility, we separately loaded the original guest with the extra writer metadata on the simplified native and JavaScript hosts. Both passed 1,242 HTTP checks, including the expected memory, file and upstream lookups. These smoke checks are excluded from the timings.

## Optimized builds

For each application we alternated six pairs of fresh Node processes. Each process ran 15 optimized SDK compilations with the compiler cache disabled, verified identical output each time and reported its first call and median of the last ten. The Wasmtime time covers compilation and serialization with the native image settings. The first precompilation in each process is excluded. Every cell is a median across processes.

| Application | Writer | First SDK ms | Warm SDK ms | Wasmtime ms | Wasm bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| HTTP | Batched | 228.35 | 104.65 | 38.08 | 90,683 |
| HTTP | Single | 228.42 | 104.50 | 37.64 | 90,474 |
| Compiler | Batched | 232.54 | 107.50 | 35.93 | 103,742 |
| Compiler | Single | 231.79 | 107.38 | 36.00 | 103,742 |

The HTTP guest shrank by 209 bytes. The small differences in build time were secondary to the runtime and maintenance trade-offs. The compiler workload has no applicable HTTP writer and produced byte-identical Wasm in both modes.

[Download the comparison data](batching.json) for process medians, paired changes and hashes. The raw archive includes every sample and the diagnostic scripts. No runtime flag or client changes were added to the project.
