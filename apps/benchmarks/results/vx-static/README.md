# Static VX rendering and the journal

The fragment renderer became faster in every warm workload on both hosts. Shipping it in the guest increased the size of the Wasm file and the cost of starting a small program. Building a site from an already compiled module also became slower. The journal spends more time publishing files than rendering pages.

## Method

- The [original checkout](https://github.com/voyd-lang/voyd/commit/c6c2a73ce7e0c5ec5ec40599eccaf0c7764bf64c) produced [these measurements](before.json) **before implementation**. We retained its optimized modules and reran them beside [the candidate](https://github.com/voyd-lang/voyd/commit/08bf8f562a2db9d6f8de43f3d1cafb5426c55cbc). [Paired results](paired.json) include hashes, latency, throughput, storage counters and environment. A second baseline checkout reproduced all four modules' executable sections exactly and provided an instrumented build. Embedded paths changed some metadata bytes.
- Apple M5 Ultra, 36 CPU cores, 256 GiB, arm64, Darwin 27.3.0. Node 26.15.1, V8 14.6.202.34-node.59, npm 11.21.3, Rust 1.99.1, Wasmtime 51.0.0. Local temporary directories. No concurrent benchmark loads. Vite 7.3.8 and Tailwind 4.3.5 on both projects.
- Follow the [reproduction steps](../../../../tests/performance/README.md#static-vx-rendering-and-site-builds). Latencies are p50 / p95 in milliseconds, nearest rank. Short series have a p95 equal to their maximum. Rates use median time before rounding. One machine and one pair of revisions cannot establish a CI budget.
- The paired harness alternates old and new each round. It uses three warmup rounds and 20 measured rounds with fresh guests on compiled modules. Both artifacts use the current host, including its compatibility implementations. The initial baseline used the original hosts. Fragment and site modules use the SDK release setting, including Binaryen. All HTML was compared before timing. Each cold V8 observation ran in a fresh process. Instrumentation, hashing, replaying the JSON and cleaning temporary output directories are outside the paired samples.

## Fragment rendering

Each call constructs the tree in Voyd and returns a string to the caller. The old path also sends JSON to the host and receives HTML back. The new path keeps the entire transformation inside Wasm. All four renderers produced identical bytes for every row.

| Workload | HTML bytes | Node via grant | Node pure | Wasmtime via grant | Wasmtime pure |
| --- | ---: | ---: | ---: | ---: | ---: |
| Paragraph | 13 | 0.08 / 0.10 | 0.03 / 0.03 | 0.04 / 0.04 | 0.02 / 0.02 |
| Article | 283 | 0.14 / 0.23 | 0.06 / 0.07 | 0.25 / 0.29 | 0.04 / 0.05 |
| Escaped article | 20,122 | 0.88 / 1.04 | 0.20 / 0.24 | 2.27 / 2.39 | 0.24 / 0.27 |
| 48 nested divs | 539 | 0.28 / 0.30 | 0.07 / 0.10 | 0.87 / 0.94 | 0.23 / 0.24 |
| 1,000 rows | 70,127 | 13.85 / 14.26 | 1.02 / 1.84 | 62.34 / 62.56 | 11.01 / 11.13 |
| 10,000 rows | 721,127 | 148.16 / 160.48 | 23.63 / 32.05 | 726.61 / 728.82 | 125.21 / 128.00 |

| Workload | Old JSON bytes | Node renders/s, old → pure | Node MB/s | Wasmtime MB/s |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 105 | 13,086 → 36,753 | 0.17 → 0.48 | 0.32 → 0.74 |
| Article | 762 | 6,942 → 16,282 | 1.96 → 4.61 | 1.14 → 6.31 |
| Escaped article | 17,529 | 1,133 → 4,919 | 22.79 → 98.98 | 8.88 → 83.81 |
| 48 nested divs | 3,511 | 3,608 → 15,219 | 1.94 → 8.20 | 0.62 → 2.35 |
| 1,000 rows | 206,552 | 72 → 977 | 5.06 → 68.50 | 1.12 → 6.37 |
| 10,000 rows | 2,084,552 | 7 → 42 | 4.87 → 30.52 | 0.99 → 5.76 |

MB/s counts a million rendered bytes per second. A 10,000-row render no longer sends 2,084,552 bytes of JSON or receives 721,127 bytes of HTML through the grant. Both benchmark entry points still return HTML to their caller. Replaying the old Node payload took 4.43 ms to parse and 10.71 ms to validate and render at the median. The overall saving also includes guest JSON encoding, bridge transfers, allocation and collection. These measurements do not isolate one cost per crossing. Even in the new renderer, ten times as many rows take 23.2 times as long in V8 and 11.4 times as long in Wasmtime.

### Compilation, startup and storage

The optimized fragment program grew **59.8%**, from 207,747 to 331,904 bytes, including the whole workload, ABI metadata and source mapping. Three repeated SDK compiles after one warmup took 121.29 / 127.53 ms before and 165.69 / 173.28 ms after. Compiler caching was off. The [SDK's last Binaryen result](../../../../packages/sdk/README.md) can still be reused for identical input. See the process-level builds below for full cold compiles.

Cold V8 includes module compilation and first execution, after loading the harness and reading the file. Each column uses five new processes. The module compile step alone took about 0.4 ms. Peak RSS includes Node and the loader. The Wasmtime column reports guest heap capacity after one render, a different metric from process RSS.

| Workload | Node cold via grant | Node cold pure | Node peak MiB p50, old → pure | Wasmtime heap MiB |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 5.88 / 5.92 | 7.15 / 7.37 | 85.6 → 99.9 | 0.0625 → 0.125 |
| Article | 6.71 / 6.81 | 7.77 / 7.86 | 86.4 → 99.7 | 0.25 → 0.25 |
| Escaped article | 9.90 / 9.95 | 8.39 / 9.12 | 90.6 → 101.4 | 0.25 → 0.5 |
| 48 nested divs | 7.44 / 7.63 | 7.61 / 7.62 | 88.4 → 100.2 | 1 → 1 |
| 1,000 rows | 33.81 / 33.96 | 14.03 / 14.28 | 133.1 → 117.5 | 32 → 16 |
| 10,000 rows | 194.77 / 204.09 | 47.77 / 48.14 | 304.0 → 233.9 | 384 → 256 |

Wasmtime's release runner compiled the module once per workload, in about 114 ms before and 133 ms after. The original compiled first in each process. Warm guest instantiation took 0.01–0.05 ms at the median. These costs matter if a small program runs just once.

For 10,000 rows the instrumented program counted 3,840,288 bytes of table allocations before and 96 after, with 19 and 8 peak live frames respectively. These counters exclude text, buffers and other WasmGC objects. Sharing one initially empty key set reduced the pure renderer's own table count from 960,192 bytes to 96 for this unkeyed workload. Keyed groups split on write. The candidate includes the character tables and code for international hostnames. An earlier version without the additional mapping and composition checks was 291,115 bytes in the same SDK workload. It accepted some malformed addresses. The final validator adds 40,789 bytes to that version.

## Generating a site from compiled Wasm

The original journal bypassed the VX grant. It exported `pages()` and used JavaScript for validation, rendering, the document shell and direct writes. The new `main()` validates and renders documents before publishing them with scoped file grants. The three-page site uses the actual starter text. Larger sites contain a home page and 99 or 999 articles with Unicode and escaped text. The new layout removes 45 bytes of shell whitespace per page. Only newline indentation outside `main` was normalized for comparison. The home page, article markup, links and compiled CSS matched.

| Pages | Original clean | Voyd clean | Voyd unchanged | Clean pages/s, old → new | Clean MB/s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 0.67 / 0.87 | 36.52 / 38.42 | 34.62 / 35.98 | 4,449 → 82 | 3.52 → 0.06 |
| 100 | 14.71 / 15.45 | 62.94 / 64.57 | 43.06 / 43.94 | 6,797 → 1,589 | 5.64 → 1.25 |
| 1,000 | 153.04 / 160.19 | 277.08 / 287.49 | 116.14 / 117.83 | 6,534 → 3,609 | 5.46 → 2.86 |

The following phases are independent medians. The old transfer includes building and decoding the tree. The corresponding new render interval includes constructing pages, checking routes and rendering. The filesystem column sums handler times, including the Node helper process and IPC. Time in the guest between operations and bridge conversions also contributes to the total above.

| Pages | Old tree + transfer | Old JS rendering | Old directory + writes | New tree + rendering | New filesystem | Of which writing | Of which renaming |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 0.27 | 0.04 | 0.31 | 0.18 | 35.72 | 0.76 | 0.49 |
| 100 | 6.45 | 0.78 | 7.23 | 2.18 | 56.82 | 9.59 | 8.83 |
| 1,000 | 76.27 | 7.58 | 67.91 | 30.35 | 218.57 | 78.78 | 76.20 |

At 1,000 pages the old tree occupied 1,284,787 bytes when encoded as JSON for scale. The actual transfer used the SDK's typed bridge. The new generator wrote 805,174 bytes including the manifest in 3,006 filesystem calls. The first directory listing took 34.95 ms including worker startup from TypeScript sources. Reading and checking the destinations took 28.29 ms. Reusing the pinned directory after checking its identity brought early clean trials down from roughly 329 to 288 ms. A rebuild of unchanged output made 1,004 calls and wrote zero bytes.

This is a deliberate tradeoff for publishing complete files, checking ownership and preserving unrelated files. Removing checks to match direct JavaScript writes would change the guarantees. A future batch interface could reduce round trips if it preserves per-operation grants and reports partial failures.

## Full builds

The [process measurements](builds.json) come from private copies of freshly installed projects. Project paths in the report are replaced by source revisions. The initial baseline used one warmup and five observations. The paired comparison below uses one warmup and seven observations per project, with the two projects alternating order. Every build starts with no output directory and verifies the resulting HTML and CSS. There is no native version of the old JavaScript project script.

| Pages | Original npm build | New npm build | New npm build with matched release settings | New native generator, no CSS |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 1,830.15 / 1,833.91 | 507.49 / 512.61 | 1,808.33 / 1,868.50 | 210.36 / 210.65 |
| 100 | 1,836.11 / 1,854.34 | 535.05 / 537.96 | 1,849.27 / 1,887.22 | 246.48 / 247.56 |
| 1,000 | 1,964.69 / 2,038.77 | 772.71 / 782.79 | 2,075.55 / 2,107.98 | 574.64 / 579.03 |

The native column measures running the release Wasm in a new `voyd-native` process, including Wasmtime compilation and file operations. The following independent commands help separate optimizer and stylesheet costs. The release CLI emits a larger program because it now contains document validation, rendering and publication. The deployed site contains neither the program nor a JavaScript rendering runtime.

| Pages | Release CLI bytes, old → new | Old npm compile | New npm compile | Old Vite only | New Vite only |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 120,592 → 470,958 | 1,533.09 / 1,551.01 | 1,673.55 / 1,780.43 | 130.75 / 138.78 | 129.10 / 137.60 |
| 100 | 121,170 → 471,621 | 1,529.87 / 1,616.99 | 1,671.68 / 1,780.91 | 129.66 / 130.35 | 129.72 / 131.53 |
| 1,000 | 121,421 → 472,090 | 1,553.34 / 1,583.25 | 1,664.71 / 1,771.29 | 128.75 / 137.28 | 129.87 / 137.63 |

At 1,000 pages the new default delivers about 1,294 pages/s including compilation and CSS, up from 509. **The main saving comes from avoiding Binaryen on a one-shot build.** The starter uses `vt run src --opt-level voyd` or the installed `voyd` equivalent. It still applies Voyd optimizations and runs from memory. `npm run compile` keeps release optimization for a reusable generator. Matching release optimization on both projects makes the new 1,000-page build 5.6% slower. CSS times stayed similar. The old workflow creates a separate npm compile process and loads its JavaScript rendering script, so the stages cannot be added or subtracted to recover a precise optimizer cost.

### Process memory during a build

A [separate pass](memory.json) ran one warmup and five builds per variant in alternating order. A Node preload recorded each process’s peak RSS on exit. Each cell shows median / p95 in MiB. The original CLI compiled the module, then `render.mjs` ran the generator and Vite. The new CLI both compiles and generates. Its filesystem helper and Vite are separate processes. These peaks cannot be summed because they can occur at different times.

| Pages | Original CLI | Original script with Vite | New CLI | New file helper | New Vite | New CLI with Binaryen |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 3,713 / 3,715 | 347 / 348 | 204 / 222 | 75 / 76 | 134 / 135 | 3,703 / 3,723 |
| 100 | 3,708 / 3,713 | 352 / 353 | 206 / 223 | 81 / 81 | 135 / 139 | 3,711 / 3,719 |
| 1,000 | 3,712 / 3,714 | 424 / 426 | 271 / 282 | 83 / 83 | 135 / 140 | 3,703 / 3,721 |

At 1,000 pages the CLI peaked at about 271 MiB with the new defaults. Both release builds peaked around 3.6 GiB in the CLI. This difference tracks the optimization setting. The renderer alone cannot explain it.

## Managed applications

We ran the existing [Happy DOM and Chromium workloads](../../../../tests/performance/README.md#vx-browser-adapter) in two sets. The first used baseline, candidate, candidate, baseline order and the second reversed the roles. Each Chrome 159.0.8154.113 run measured 240 reversals of 1,000 keyed buttons under the single `run` API. Each Happy DOM run measured 40 updates per size and mode and checked 100 teardown cycles. All checks passed. The managed presentation estimate stayed at 199,821 bytes.

An intermediate version added 12 optional fields directly to every element. In two Chrome runs its median click time rose to 4.4 ms from 4.0–4.1 ms on the original branch. Moving them into one optional `VxDocumentAttrs` record restored the original range. The managed encoder only checks for the presence of the record. Static rendering also benefits from smaller ordinary elements.

| [Final runs](managed.json) | Happy DOM to idle | Chrome to idle | Chrome through forced layout |
| --- | ---: | ---: | ---: |
| 1. Original | 7.57 / 8.02 | 4.1 / 5.1 | 5.7 / 7.2 |
| 2. Candidate | 7.53 / 7.88 | 4.1 / 5.1 | 5.8 / 7.3 |
| 3. Candidate | 7.51 / 7.99 | 4.2 / 5.6 | 5.8 / 7.5 |
| 4. Original | 7.30 / 7.71 | 4.1 / 5.1 | 5.7 / 7.1 |
| 5. Candidate | 7.39 / 7.89 | 4.1 / 5.5 | 5.8 / 7.4 |
| 6. Original | 7.30 / 7.87 | 4.1 / 5.2 | 5.7 / 7.1 |
| 7. Original | 7.43 / 7.82 | 4.1 / 5.1 | 5.8 / 7.2 |
| 8. Candidate | 7.33 / 7.79 | 4.1 / 5.2 | 5.8 / 7.6 |

All four original click medians were 4.1 ms. The new median was 4.1 ms in three trials and 4.2 ms in one. The candidate showed a small tail cost. Two trials took 5.5–5.6 ms at p95 compared with 5.1–5.2 ms across the original trials. With forced layout, the candidate's p95 was 0.1–0.5 ms higher. These measurements exclude paint and compositing.
