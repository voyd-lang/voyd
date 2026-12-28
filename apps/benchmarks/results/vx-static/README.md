# Static VX rendering and the journal

The fragment renderer became faster in every warm workload on both hosts. Shipping it in the guest increased the size of the Wasm file and the cost of starting a small program. Building a site from an already compiled module also became slower. The journal spends more time publishing files than rendering pages.

## Method

- The [original checkout](https://github.com/voyd-lang/voyd/commit/c6c2a73ce7e0c5ec5ec40599eccaf0c7764bf64c) produced [these measurements](before.json) **before implementation**. We retained its optimized modules and reran them beside [the candidate](https://github.com/voyd-lang/voyd/commit/ccafeb918e776042febee7403722f4dff6db27b8). [Paired results](paired.json) include hashes, latency, throughput, storage counters and environment. A second baseline checkout reproduced all four modules' executable sections exactly and provided an instrumented build. Embedded paths changed some metadata bytes.
- Apple M5 Ultra, 36 CPU cores, 256 GiB, arm64, Darwin 27.3.0. Node 26.15.1, V8 14.6.202.34-node.59, npm 11.21.3, Rust 1.99.1, Wasmtime 51.0.0. Local temporary directories. No concurrent benchmark loads. Vite 7.3.8 and Tailwind 4.3.5 on both projects.
- Follow the [reproduction steps](../../../../tests/performance/README.md#static-vx-rendering-and-site-builds). Latencies are p50 / p95 in milliseconds, nearest rank. Short series have a p95 equal to their maximum. Rates use median time before rounding. One machine and one pair of revisions cannot establish a CI budget.
- The paired harness alternates old and new each round. It uses three warmup rounds and 20 measured rounds with fresh guests on compiled modules. Both artifacts use the current host, including its compatibility implementations. The initial baseline used the original hosts. Fragment and site modules use the SDK release setting, including Binaryen. All HTML was compared before timing. Each cold V8 observation ran in a fresh process. Instrumentation, hashing, replaying the JSON and cleaning temporary output directories are outside the paired samples.

## Fragment rendering

Each call constructs the tree in Voyd and returns a string to the caller. The old path also sends JSON to the host and receives HTML back. The new path keeps the entire transformation inside Wasm. All four renderers produced identical bytes for every row.

| Workload | HTML bytes | Node via grant | Node pure | Wasmtime via grant | Wasmtime pure |
| --- | ---: | ---: | ---: | ---: | ---: |
| Paragraph | 13 | 0.08 / 0.10 | 0.03 / 0.03 | 0.04 / 0.04 | 0.02 / 0.02 |
| Article | 283 | 0.14 / 0.24 | 0.06 / 0.07 | 0.25 / 0.27 | 0.05 / 0.06 |
| Escaped article | 20,122 | 0.89 / 1.14 | 0.21 / 0.24 | 2.26 / 2.32 | 0.26 / 0.28 |
| 48 nested divs | 539 | 0.28 / 0.34 | 0.07 / 0.14 | 0.88 / 0.91 | 0.25 / 0.26 |
| 1,000 rows | 70,127 | 13.80 / 14.31 | 1.02 / 1.81 | 62.75 / 63.11 | 11.18 / 11.29 |
| 10,000 rows | 721,127 | 149.23 / 163.56 | 23.74 / 25.17 | 718.31 / 721.78 | 114.59 / 115.53 |

| Workload | Old JSON bytes | Node renders/s, old → pure | Node MB/s | Wasmtime MB/s |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 105 | 13,230 → 37,736 | 0.17 → 0.49 | 0.32 → 0.55 |
| Article | 762 | 6,924 → 16,472 | 1.96 → 4.66 | 1.15 → 5.39 |
| Escaped article | 17,529 | 1,128 → 4,771 | 22.69 → 96.01 | 8.92 → 78.46 |
| 48 nested divs | 3,511 | 3,619 → 15,296 | 1.95 → 8.24 | 0.61 → 2.18 |
| 1,000 rows | 206,552 | 72 → 978 | 5.08 → 68.60 | 1.12 → 6.27 |
| 10,000 rows | 2,084,552 | 7 → 42 | 4.83 → 30.37 | 1.00 → 6.29 |

MB/s counts a million rendered bytes per second. A 10,000-row render no longer sends 2,084,552 bytes of JSON or receives 721,127 bytes of HTML through the grant. Both benchmark entry points still return HTML to their caller. Replaying the old Node payload took 4.48 ms to parse and 10.74 ms to validate and render at the median. The overall saving also includes guest JSON encoding, bridge transfers, allocation and collection. These measurements do not isolate one cost per crossing. Even in the new renderer, ten times as many rows take about 23 times as long in V8, compared with about ten times in Wasmtime.

### Compilation, startup and storage

The optimized fragment program grew **40.1%**, from 207,747 to 291,115 bytes, including the whole workload, ABI metadata and source mapping. Three repeated SDK compiles after one warmup took 121.29 / 127.53 ms before and 159.46 / 167.75 ms after. Compiler caching was off. The [SDK's last Binaryen result](../../../../packages/sdk/README.md) can still be reused for identical input. See the process-level builds below for full cold compiles.

Cold V8 includes module compilation and first execution, after loading the harness and reading the file. Each column uses five new processes. The module compile step alone took about 0.4 ms. Peak RSS includes Node and the loader. The Wasmtime column reports guest heap capacity after one render, a different metric from process RSS.

| Workload | Node cold via grant | Node cold pure | Node peak MiB p50, old → pure | Wasmtime heap MiB |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 5.87 / 6.05 | 7.09 / 7.13 | 85.5 → 99.2 | 0.0625 → 0.125 |
| Article | 6.67 / 6.70 | 7.71 / 7.73 | 85.8 → 99.4 | 0.25 → 0.25 |
| Escaped article | 9.95 / 10.04 | 8.33 / 8.38 | 90.6 → 101.1 | 0.25 → 0.5 |
| 48 nested divs | 7.59 / 7.90 | 7.73 / 8.06 | 88.2 → 99.9 | 1 → 1 |
| 1,000 rows | 33.82 / 33.97 | 13.90 / 13.99 | 133.3 → 117.1 | 32 → 16 |
| 10,000 rows | 201.28 / 204.10 | 48.12 / 48.64 | 304.2 → 233.2 | 384 → 192 |

Wasmtime's release runner compiled the module once per workload, in about 109 ms before and 128 ms after. The original compiled first in each process. Warm guest instantiation took 0.01–0.05 ms at the median. These costs matter if a small program runs just once.

For 10,000 rows the instrumented program counted 3,840,288 bytes of table allocations before and 96 after, with 19 and 8 peak live frames respectively. These counters exclude text, buffers and other WasmGC objects. Sharing one initially empty key set reduced the pure renderer's own table count from 960,192 bytes to 96 for this unkeyed workload. Keyed groups split on write. Encoding deltas in the Unicode classification table reduced an intermediate optimized CLI build from 331,689 to 300,902 bytes.

## Generating a site from compiled Wasm

The original journal bypassed the VX grant. It exported `pages()` and used JavaScript for validation, rendering, the document shell and direct writes. The new `main()` validates and renders documents before publishing them with scoped file grants. The three-page site uses the actual starter text. Larger sites contain a home page and 99 or 999 articles with Unicode and escaped text. The new layout removes 45 bytes of shell whitespace per page. Only newline indentation outside `main` was normalized for comparison. The home page, article markup, links and compiled CSS matched.

| Pages | Original clean | Voyd clean | Voyd unchanged | Clean pages/s, old → new | Clean MB/s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 0.66 / 0.75 | 36.81 / 37.77 | 35.27 / 36.16 | 4,567 → 82 | 3.61 → 0.06 |
| 100 | 14.66 / 15.38 | 63.38 / 64.86 | 43.32 / 44.85 | 6,823 → 1,578 | 5.66 → 1.24 |
| 1,000 | 150.76 / 160.09 | 284.11 / 294.43 | 117.81 / 122.07 | 6,633 → 3,520 | 5.55 → 2.79 |

The following phases are independent medians. The old transfer includes building and decoding the tree. The corresponding new render interval includes constructing pages, checking routes and rendering. The filesystem column sums handler times, including the Node helper process and IPC. Time in the guest between operations and bridge conversions also contributes to the total above.

| Pages | Old tree + transfer | Old JS rendering | Old directory + writes | New tree + rendering | New filesystem | Of which writing | Of which renaming |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 0.28 | 0.04 | 0.31 | 0.18 | 36.15 | 0.79 | 0.50 |
| 100 | 6.34 | 0.81 | 7.07 | 2.27 | 57.70 | 9.70 | 8.88 |
| 1,000 | 74.60 | 7.39 | 67.88 | 30.21 | 226.91 | 81.44 | 77.75 |

At 1,000 pages the old tree occupied 1,284,787 bytes when encoded as JSON for scale. The actual transfer used the SDK's typed bridge. The new generator wrote 805,174 bytes including the manifest in 3,006 filesystem calls. The first directory listing took 35.00 ms including worker startup from TypeScript sources. Reading and checking the destinations took 30.95 ms. Reusing the pinned directory after checking its identity brought early clean trials down from roughly 329 to 288 ms. A rebuild of unchanged output made 1,004 calls and wrote zero bytes.

This is a deliberate tradeoff for publishing complete files, checking ownership and preserving unrelated files. Removing checks to match direct JavaScript writes would change the guarantees. A future batch interface could reduce round trips if it preserves per-operation grants and reports partial failures.

## Full builds

The [process measurements](builds.json) come from private copies of freshly installed projects. Project paths in the report are replaced by source revisions. The initial baseline used one warmup and five observations. The paired comparison below uses one warmup and seven observations per project, with the two projects alternating order. Every build starts with no output directory and verifies the resulting HTML and CSS. There is no native version of the old JavaScript project script.

| Pages | Original npm build | New npm build | New npm build with matched release settings | New native generator, no CSS |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 1,794.57 / 1,817.40 | 493.74 / 505.08 | 1,806.62 / 1,816.70 | 206.07 / 207.07 |
| 100 | 1,800.02 / 1,832.12 | 524.83 / 528.74 | 1,826.12 / 1,859.69 | 244.73 / 250.68 |
| 1,000 | 1,966.53 / 2,004.65 | 761.56 / 782.94 | 2,069.06 / 2,131.67 | 925.59 / 969.70 |

The native column measures running the release Wasm in a new `voyd-native` process, including Wasmtime compilation and file operations. The following independent commands help separate optimizer and stylesheet costs. The release CLI emits a larger program because it now contains document validation, rendering and publication. The deployed site contains neither the program nor a JavaScript rendering runtime.

| Pages | Release CLI bytes, old → new | Old npm compile | New npm compile | Old Vite only | New Vite only |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 120,592 → 429,908 | 1,534.08 / 1,591.70 | 1,644.65 / 1,747.52 | 130.20 / 134.19 | 130.71 / 132.66 |
| 100 | 121,170 → 430,573 | 1,516.61 / 1,552.85 | 1,627.28 / 1,722.61 | 131.32 / 133.33 | 130.64 / 131.29 |
| 1,000 | 121,421 → 431,042 | 1,549.63 / 1,610.05 | 1,649.79 / 1,760.80 | 131.20 / 140.97 | 131.01 / 138.73 |

At 1,000 pages the new default delivers about 1,313 pages/s including compilation and CSS, up from 509. **The main saving comes from avoiding Binaryen on a one-shot build.** The starter uses `vt run src --opt-level voyd` or the installed `voyd` equivalent. It still applies Voyd optimizations and runs from memory. `npm run compile` keeps release optimization for a reusable generator. Matching release optimization on both projects makes the new 1,000-page build 5.2% slower. CSS times stayed similar. The old workflow creates a separate npm compile process and loads its JavaScript rendering script, so the stages cannot be added or subtracted to recover a precise optimizer cost.

## Managed applications

We ran the existing [Happy DOM and Chromium workloads](../../../../tests/performance/README.md#vx-browser-adapter) in baseline, candidate, candidate, baseline order. Each Chrome 159.0.8154.113 run measured 240 reversals of 1,000 keyed buttons under the single `run` API. Each Happy DOM run measured 40 updates per size and mode and checked 100 teardown cycles. All checks passed. The managed presentation estimate stayed at 199,821 bytes.

An intermediate version added 12 optional fields directly to every element. In two Chrome runs its median click time rose to 4.4 ms from 4.0–4.1 ms on the original branch. Moving them into one optional `VxDocumentAttrs` record restored the original range. The managed encoder only checks for the presence of the record. Static rendering also benefits from smaller ordinary elements.

| [Final runs](managed.json) | Happy DOM to idle | Chrome to idle | Chrome through forced layout |
| --- | ---: | ---: | ---: |
| Original, first | 7.40 / 7.94 | 4.0 / 5.0 | 5.7 / 6.9 |
| Candidate, second | 7.38 / 8.05 | 4.1 / 5.1 | 5.8 / 7.4 |
| Candidate, third | 7.36 / 7.84 | 4.0 / 5.1 | 5.7 / 7.1 |
| Original, last | 7.22 / 7.72 | 4.0 / 5.1 | 5.7 / 7.2 |

These runs show small tail variation. They exclude paint and compositing.
