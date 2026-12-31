# Performance checks

Run these opt-in workloads from the repository root with Node 26 or newer after installing dependencies. The suspended-frame probe counts live Wasm callers across a local resumption.

## Compiler memory growth

Run `npm run -w @voyd-lang/performance-tests check:binaryen` in a separate process. The probe forces the Binaryen compiler heap to grow with a live GC type builder, observes detached buffers, and requests Wasm text with optimization off and on. It disables the SDK cache so every resize exercises Binaryen. It validates, instantiates and resumes all ten modules after the last resize. This allocates about 240 MiB of compiler heap on Binaryen 125. The allocator calls and temporary observation of `Memory.grow` are confined to the probe.

The [application benchmarks](../../apps/benchmarks/README.md) measure HTTP and raytracing performance separately.

## Static VX rendering and site builds

Run `npm -w @voyd-lang/performance-tests run bench:vx:static` for the current renderer and generator. Add `-- --cold` for five fresh Node processes per fragment. These are opt-in measurements with no CI timing thresholds. The [VX proposal](../../docs/proposals/restore-vx.md#static-rendering-measurements) records results and tradeoffs.

### Compare the original renderers

Start from the candidate checkout on Node 26 and npm 11 with dependencies installed. The following commands keep the old compiler and standard library together in a disposable clone. The capture must run from **that clone's root** so TypeScript resolves its packages. The fixture adds the old effect annotation during capture. An assertion verifies that it actually sent JSON to the legacy grant.

```sh
work=$(mktemp -d)
git clone --local --no-checkout . "$work/base"
git -C "$work/base" switch --detach c6c2a73ce7e0c5ec5ec40599eccaf0c7764bf64c
npm --prefix "$work/base" ci
cp tests/performance/scripts/vx-static.mjs tests/performance/scripts/vx-static.voyd \
  tests/performance/scripts/vx-static-cold.mjs tests/performance/scripts/vx-posts.mjs \
  "$work/base/tests/performance/scripts/"
(
  cd "$work/base" &&
  node --conditions=voyd-source --import tsx tests/performance/scripts/vx-static.mjs \
    --capture "$work/original" --output "$work/before.json"
)
cargo build --manifest-path native/Cargo.toml -p voyd-runner --locked --release \
  --example vx_static --bin voyd-native
npm -w @voyd-lang/performance-tests run bench:vx:static -- \
  --baseline "$work/original" --native --cold --samples 20 --output "$work/paired.json"
```

Omit the Cargo build and both uses of `--native` for a Node-only comparison. Use absolute paths for results and inputs because npm runs in the workspace directory. Each capture needs a new directory. Only use trusted local modules.

- The [fixture](scripts/vx-static.voyd) selects a paragraph, a journal article, escaped multilingual text, 48 nested containers, or 1,000 and 10,000 list items with attributes. The [driver](scripts/vx-static.mjs) checks HTML digests before measuring. It alternates the order each round and discards three warmups. Each invocation creates a fresh guest on a compiled module, builds the tree and returns the final string. Times are milliseconds. Rates use the unrounded median. The [Wasmtime runner](../../native/crates/runner/examples/vx_static.rs) also reports compilation, instantiation and guest heap capacity.
- SDK compilation uses `optimize: true` and `compilerCache: "none"`. It discards one warmup and reports three repeated compiles. The post-link optimizer can reuse identical input. Use the separate CLI measurements below for cold builds. Size includes debug and ABI metadata, so absolute checkout paths can change the exact byte count.
- Cold V8 times start after imports and reading bytes. They include module compilation and the first invocation. Peak RSS includes the Node process and loader. The separate instrumented run counts [table storage](../../docs/architecture/runtime-values.md#reproducing-the-measurements) and live frames. These counters exclude other WasmGC allocations. The legacy payload size is the actual UTF-8 JSON argument. Parse and host validation/render timings replay that argument independently.
- Site runs use 3, 100 and 1,000 pages. The original starter returns typed trees through `pages()` and calls `renderNodeToString` in JavaScript. Its JSON size estimates data volume. The actual transfer uses the SDK bridge. The new generator uses real CLI grants, starting a fresh filesystem helper per run. Its render interval starts when the public asset listing returns and ends at directory creation. Filesystem timings include grant handlers, helper startup and IPC. The unchanged pass reuses the last successful files. Temporary directory cleanup and CSS processing are outside these measurements.

### Measure end-to-end builds

Keep the same `work` directory. Bootstrap pristine projects using each checkout. The [build benchmark](scripts/vx-static-build.mjs) copies the source, shares the installed dependencies and only clears generated output inside its disposable copies.

```sh
(cd "$work/base" && node apps/cli/bin/vt.js bootstrap "$work/old" --template vx-static)
node apps/cli/bin/vt.js bootstrap "$work/new" --template vx-static
npm --prefix "$work/old" install
npm --prefix "$work/new" install
npm -w @voyd-lang/performance-tests run bench:vx:build -- \
  --native --samples 7 --output "$work/builds.json" "$work/old" "$work/new"
```

The benchmark alternates project order after one warmup. It times complete `npm run compile`, Vite-only and `npm run build` processes independently. An additional candidate build uses `--opt` to match the original release setting. The optional native time runs the compiled generator, including Wasmtime startup and writes, without CSS. Each build checks the route set, HTML and stylesheet. The original shell loses only its newline indentation around the VX body for comparison. All bytes inside `main` are significant.

Run a separate pass to measure Node process memory during both default production builds and the candidate with matching release optimization.

```sh
npm -w @voyd-lang/performance-tests run bench:vx:build -- \
  --memory --samples 5 --output "$work/memory.json" "$work/old" "$work/new"
```

This pass loads a [small recorder](scripts/vx-static-rss.mjs) only in the build subprocesses. Each Node process reports its own peak RSS in KiB on exit. The report groups processes by the name of the entry script and takes the maximum per name for each build. It keeps the same warmup, alternating order and output checks. Peaks may occur at different times and cannot be added to obtain a simultaneous total.

## VX browser adapter

Run `npm -w @voyd-lang/performance-tests run bench:vx`. One optimized program renders and reverses both a single button and 1,000 keyed buttons through the managed runner and the portable JavaScript-owned adapter. After two warm-ups it reports p50 and p95 for ten first renders and forty click-to-idle updates per mode and size. Compilation is excluded. The JSON byte count is a reproducible proxy for the presentation data, measured separately from latency. Happy DOM timings do not include browser layout, paint, networking or worker transfer.

The script verifies node identity across reversals and checks 100 additional mount and disposal cycles for retained tasks, continuations, frames, listeners, subscriptions and queued input. Timings have no pass threshold.

### Measure a managed app in Chrome

Run `npm -w @voyd-lang/performance-tests run bench:vx:browser` with Chrome installed. Set `VOYD_BROWSER` to select a particular Chromium executable. The [browser benchmark](scripts/vx-browser.mjs) compiles the same view with only `main` exported. This exercises frame transfer even when the application never returns a view to JavaScript.

Each of six mounts warms up for 10 clicks and measures 40 complete reversals of 1,000 keyed buttons. The report separates click-to-idle time from the cost of forcing style and layout immediately afterward. It calculates the combined percentile from each click's total duration. Paint, compositing and physical input latency are outside the measurement.

### Profile a managed reversal

```sh
npm -w @voyd-lang/performance-tests run profile:vx -- /tmp/vx-1000.cpuprofile
```

Open the file in the Chrome DevTools Performance panel or VS Code. Omit the path for a summary only. This command runs the [same workload](scripts/vx-workload.mjs) in a fresh process, warms one 1,000-button mount for 20 clicks, then samples 200 reversals from click through `idle()`. Compilation, mounting, payload measurement and disposal happen outside the profile. Use `bench:vx` for unsampled timings.

The [profiler](scripts/vx-profile.mjs) assigns each V8 sample to the innermost recognized phase. Percentages describe samples across the run. A long pause can shift them even if the median barely changes.

| Phase | Work |
| --- | --- |
| `guest` | Resume the application, update its model and build the view |
| `encodeFrame` | Flatten the view and build the presentation and handler table in Wasm |
| `convertArguments` | Read WasmGC arguments and construct checked host values, including any fallback graph reads |
| `unpack` | Separate graph extraction in older profiles that called `readArgs` before conversion |
| `decodeFrame`, `normalize` | Reconstruct and validate the tree, then prepare renderer input |
| `dom` | Match keys, move nodes, patch attributes and update event bindings |
| `convertReply` | Return host replies to the running application |
| `gc`, `other` | Garbage collection, scheduling and samples without a recognized caller |

To estimate frame encoding and transfer together, add `encodeFrame` and `convertArguments`, plus `unpack` when present. The managed path passes typed values directly. It never stringifies the frame. Inspect the raw trace if a phase disappears after renaming a function or switching V8 versions.

## Storage and stack depth

```sh
npm run test:acceptance:measure
VOYD_STORAGE_REPORT=/tmp/voyd-storage.json npm run test:perf
```

The first command runs the three implementation budgets in the acceptance suite. The second runs independent controls through the public SDK. The optional report path receives JSON with Node and V8 versions, raw counter observations, individual timing samples and medians. To show the tables in the terminal, run `npx vitest run tests/performance/src/storage.test.ts --silent=false`.

- Compare direct, trait-dispatched and closure tail calls with ordinary recursion at increasing depths. A separate handler probe checks that suspended callers stay in the live-frame count.
- Replace two keys in a 128-entry dictionary with separate and chained calls, with and without a retained snapshot. Two independently modified copies check that the counters detect both detachments.
- Compare repeated warm runs of optimized code with instrumentation disabled. The timing comparison has no pass threshold.

See [runtime measurements](../../docs/architecture/runtime-values.md#reproducing-the-measurements) for observed results and the limits of storage accounting.

## Editor performance

```sh
npm --workspace @voyd-lang/performance-tests run bench:editor
```

The [editor benchmark](scripts/language-server.mjs) generates an entry module and 500 leaf modules in a temporary directory. It applies five edits and compares each cached project's diagnostics and hover text with a clean analysis. It reports the initial analysis time, medians for subsequent analyses and hover, the speedup over clean analysis and peak resident memory.

Set `VOYD_LS_PERF_LEAF_COUNT`, `VOYD_LS_PERF_FUNCTIONS` or `VOYD_LS_PERF_EDIT_RUNS` to positive integers to change the number of leaf modules, functions per leaf or edits. The default is one function per leaf. `VOYD_LS_PERF_MIN_SPEEDUP` optionally requires a minimum ratio of median clean analysis time to median post-edit analysis time. Its default is zero.
