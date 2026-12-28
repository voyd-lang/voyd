# Performance checks

Run these opt-in workloads from the repository root with Node 26 or newer after installing dependencies. The suspended-frame probe counts live Wasm callers across a local resumption.

## Compiler memory growth

Run `npm run -w @voyd-lang/performance-tests check:binaryen` in a separate process. The probe forces the Binaryen compiler heap to grow with a live GC type builder, observes detached buffers, and requests Wasm text with optimization off and on. It disables the SDK cache so every resize exercises Binaryen. It validates, instantiates and resumes all ten modules after the last resize. This allocates about 240 MiB of compiler heap on Binaryen 125. The allocator calls and temporary observation of `Memory.grow` are confined to the probe.

The [application benchmarks](../../apps/benchmarks/README.md) measure HTTP and raytracing performance separately.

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
