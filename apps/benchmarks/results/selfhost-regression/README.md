# Self-hosted compiler regression check

The [runner](../../../../scripts/selfhost/regression.mjs) compares the current Voyd compiler with a reviewed [reference](baseline.json). The workload stays at `e8e93759` so that adding source to the compiler does not silently increase the size of the input being timed. Fetch that revision in shallow checkouts. The compiler under test must still bootstrap from its own current sources.

Use a quiet machine, the [native prerequisites](../../../../native/README.md), Node 26 and npm 11. Run from the repository root after `npm ci`. The mixed service listens on loopback.

```sh
npm run build
npm run bootstrap:selfhost
npm run bench:regression
npm run bench:regression -- --compiler-only --out apps/benchmarks/out/compiler-only
```

The [measurement workflow](../../../../.github/workflows/measure.yml) retains the JSON report even on a failed comparison. Each report includes raw observations, the hashes of both runtime objects, compiler and source fingerprints, engine versions, cache policies and individual decisions. The original reference has a dirty marker because the runner and unrelated CLI and example edits were present. Its compiler input digest equals the digest of the Git archive. The compiler emitted byte-identical stage 3 from this input.

## Results

The initial three processes ran on an Apple M5 Ultra, macOS 27.3, Node 26.15.1 and Wasmtime 51.0.0. A [separate unchanged run](unchanged.json) passed all 32 comparisons. Lower is better in this table.

| Measurement | Reference | Unchanged |
| --- | ---: | ---: |
| Full build, ms | 235.94 | 235.65 |
| One-file edit, ms | 175.85 | 174.38 |
| Semantic analysis, ms | 101.31 | 101.10 |
| SDK post-link, ms | 1,367.21 | 1,359.25 |
| Process peak before post-link, KiB | 525,856 | 525,232 |
| Closed build WasmGC constructions | 9,187,319 | 9,187,319 |
| Dictionary copies / copied entries | 5,415 / 149,773 | 5,415 / 149,773 |
| Linked compiler bytes | 1,724,049 | 1,724,049 |
| V8 bytecode / frame, ms | 0.863 / 5.206 | 0.870 / 5.225 |
| Wasmtime bytecode / frame, ms | 2.073 / 7.585 | 2.071 / 7.577 |
| V8 mixed batch, ms | 328.89 | 339.45 |
| Wasmtime mixed batch, ms | 297.18 | 287.43 |

## Interpretation

- Each compiler process measures SDK setup and the first build separately. Warm builds alternate uncached compilation and a [localized edit](../../../../scripts/selfhost/compiler-edit.mjs) in a retained session. Each of the two edits must match a fresh compile byte for byte. The compiler sample excludes three warmups and records seven calls. Process peaks include the Node host and both SDKs. Release peak includes Binaryen.
- Separate passes [time the phases](../../../../scripts/selfhost/phase-probes.mjs), count [WasmGC construction instructions](../../../../scripts/selfhost/allocations.mjs) and measure [dictionary storage](../../../../docs/architecture/runtime-values.md). Probed builds must agree with ordinary output. Storage counters describe instrumented operations and omit GC overhead. The actual SDK post-link pass runs with no cache and must match `release` output. The semantics phase measures typing within the full project. [V-508](https://linear.app/voyd-lang/issue/V-508) owns the separate typing microbenchmarks.
- [Application runs](../../../../scripts/selfhost/regression-programs.mjs) use one Voyd release artifact per workload. V8 and Wasmtime JIT receive the same bytes. The runner verifies the embedded guest, the 4,096-binding bytecode result, every 320 × 180 frame and all mixed HTTP responses and account reads. Each server handles 24,000 warmups and five batches of 24,000 requests at eight connections with no added upstream delay. Times exclude engine setup. Engine order reverses each round. Heap policy stays fixed within each engine.
- The [policy](../../../../scripts/selfhost/regression-policy.mjs) takes the median of process medians. Count growth above 2% fails directly. Timings and resident memory use the largest of 8%, three baseline median absolute deviations and a minimum of 0.05 ms or 8 MiB. The initial edit dispersion was under 2 ms but individual HTTP batches varied by over 10 ms. A candidate cannot raise its own allowance. A timing or memory overrun triggers two more fresh rounds before a decision. Test failures and incorrect outputs stop immediately.
- Different host or engine settings make timings informational. Stable counts remain active. For a timing comparison on a different machine, record the accepted revision there, keep its report, then pass `--baseline /absolute/path/to/report.json` when measuring the change. Also run against the checked-in reference to catch cumulative drift. Small local timing changes do not establish a speedup.

## Verify and update

The [disabled-cache control](no-reuse.json) increased median edit time from 175.85 to 233.70 ms (+32.9%). After three fresh processes, only the edit metric failed. Run the control on a matching machine. It changes only the SDK cache policy for edits. The command should exit with status 1 and identify the edit slowdown.

```sh
npm run bench:regression -- --compiler-only --no-reuse --out apps/benchmarks/out/control
```

To propose an update, run the ordinary check first and inspect each cost change. Keep the previous workload by passing its full `sourceRevision` to `--record --source SHA --out apps/benchmarks/out/proposed`. This always collects three rounds. Review its `report.json` alongside the unchanged and disabled-cache controls. Replace the tracked report only with an explanation of the accepted tradeoff, updated controls and a reproducible revision. To advance the workload deliberately, omit `--source` on a clean checkout and measure both producers on that new input before comparing. Never advance the reference automatically after a merge.
