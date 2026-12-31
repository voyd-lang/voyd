# Peak memory and latency of self-hosted SDK builds

On the compiler project from [main after #804](https://github.com/voyd-lang/voyd/commit/9dc08a8b5b72172fb3beb873ec0c071177237772), the median process peak fell **45% before post-link** and **35% including post-link**. A full compile took **247 ms**, down from 433 ms. Changing one body took **2.58 ms**, down from 12.18 ms. Each build used the public SDK and produced a validated module.

For [V-532](https://linear.app/voyd-lang/issue/V-532), the [main samples](main-before.json) and [optimized samples](main-after.json) measure the same input (`41e7531e1beb…`) with the producers at `9dc08a8b` and `524f8720`. The [retained heap diagnostic](#what-remains-live) measures the data kept between edits separately.

## Results on the merged project

| Measurement | Main | Optimized | Change |
| --- | ---: | ---: | ---: |
| Peak before post-link, KiB | 1,022,608 | 562,608 | −45.0% |
| Peak including post-link, KiB | 1,198,192 | 778,704 | −35.0% |
| Full build, ms | 433.42 | 247.16 | −43.0% |
| One-body edit, ms | 12.18 | 2.58 | −78.9% |
| Uncached Binaryen post-link, ms | 1,891.68 | 1,775.92 | −6.1% |
| WasmGC construction instructions executed | 19,831,722 | 5,869,917 | −70.4% |
| Linked module, bytes | 2,652,009 | 2,535,332 | −4.4% |
| Dictionary and set allocation, bytes | 30,952,832 | 16,110,976 | −47.9% |
| Entries copied | 380,408 | 291,367 | −23.4% |
| Full table copies | 7,794 | 7,809 | +0.2% |

The first SDK load and compile together took a median 619.15 ms on main and 420.74 ms here. Loading alone took 23.62 and 24.44 ms. The table above measures the module emitted for a fixed input. The **compiler shipped with the SDK** grew from 2,652,009 to 2,884,156 bytes (+8.8%) as its own sources grew. The analysis module grew 1.3%, from 2,529,222 to 2,562,219 bytes. The regular runtime object grew 3.7%, from 491,431 to 509,776 bytes.

| Peak RSS, KiB | Process 1 | Process 2 | Process 3 |
| --- | ---: | ---: | ---: |
| Main | 1,045,968 | 958,048 | 1,022,608 |
| Optimized | 562,608 | 545,568 | 569,488 |
| Main including post-link | 1,207,776 | 1,116,112 | 1,198,192 |
| Optimized including post-link | 778,704 | 774,928 | 801,232 |

Peak resident set size (RSS) covers the Node process with two SDKs. Allocation pressure and the timing of collections both affect it. The [storage counters](../../../../docs/architecture/runtime-values.md#storage-counters) cover only table backing stores. Construction counts have no size weighting.

Separate instrumented builds put the largest time saving in semantics (208.91 to 105.26 ms), followed by parsing (64.35 to 38.74 ms) and planning (43.85 to 25.31 ms). The [phase probes](../../../../scripts/selfhost/phase-probes.mjs) charge declaration indexing and transfer to the SDK and include call relocation in runtime linking, even when code motion changes where those operations run. Each probe must reproduce the ordinary binary. Phase medians come from different samples than the wall times.

## What changed

- The [compiler](../../../../packages/compiler/src/compiler.voyd) **shortens the lifetime of large graphs**. It skips syntax retention on one-shot builds and releases checked instructions before runtime linking. Sessions keep compact syntax, checked bodies and source positions, with full spans available for long or cross-file locations.
- The **semantic checker** [limits access analysis to handlers](journal.md#separate-dynamic-calls-from-handler-access-analysis) and preserves declared effects for dynamic calls. It reuses resolved effects, signatures and overload information and indexes wide scopes and method groups.
- The **code generator** specializes record snapshots, table lookups and array operations. It borrows storage when it can prove ownership and bounds and keeps general fallbacks. [Private runtime format 4](../../../../docs/architecture/runtime-values.md) packs record metadata. The loader checks compiler and runtime compatibility and accepts matched older pairs, including the pinned seed. Both hosts recognize the optional [`$byteCopy` accessor](../../../../docs/architecture/wasm-abi.md). Published capability and operation IDs are unchanged.
- **Incremental builds** check dependencies before reusing a body, patch only verified edits, and detach shared buffers before writing. The [SDK](../../../../packages/sdk/README.md#self-hosted-compiler) keeps one release result per session. Compatible source map and passive data edits can reuse optimized Wasm instructions. Other changes run the regular linker or optimizer. The SDK [requests the full image](journal.md#keep-a-weak-reference-to-the-last-linked-image-during-checks) if the previous one was collected.

## What remains live

The [main](retained-main.json) and [optimized](retained-final.json) diagnostic runs alternate the two compiler inputs 300 times. Each edit matches the corresponding fresh output digest from its own producer. At the last checkpoint the optimized compiler checked and emitted one body, reused 1,356 signatures and reused 1,761 bodies.

| V8 heap used, decimal MB | Main | Optimized |
| --- | ---: | ---: |
| Initial session build | 109.24 | 51.79 |
| After 1 edit | 107.18 | 51.88 |
| After 10 | 107.43 | 52.13 |
| After 50 | 106.30 | 51.06 |
| After 100 | 106.33 | 51.08 |
| After 300 | 106.37 | 51.14 |
| Session released | 7.11 | 7.31 |

In disposable builds, removing one or more guest roots after the first compile gave the following **total** heap sizes. The workspace and parse cache share trees, so the reductions overlap. These single samples describe reachability. They cannot predict the process peak.

| Roots removed | [Main](journal.md#attribute-retained-memory-on-the-merged-project), MB | Optimized, MB |
| --- | ---: | ---: |
| None | 109.10 | 51.54 |
| Linked image | 104.18 | 47.50 |
| Checked snapshot | 68.27 | 40.36 |
| Both | 63.13 | 36.09 |
| Both and workspace | 60.63 | 33.64 |
| Both and parse cache | 61.31 | 34.50 |
| All four | 14.82 | 15.13 |
| All four and decoded runtime | 14.21 | 14.42 |

In the [retention script](../../../../scripts/selfhost/retained-memory.mjs), three explicit collections follow a return to the event loop at each measurement. Only reachability probes use forced collection. The timed runs and RSS comparisons use default V8 settings throughout.

## Fixed inputs and the regression gate

The starting revision `2f7922e3` predates the language server merge. The second is the smaller historical compiler used by the regression runner. Keep comparisons within a project. All rows here use three fresh processes.

| Input | Producer and samples | Full ms | Edit ms | Post-link ms | Peak KiB | With post-link KiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Start `c4bb09b0ec…` | [Start](before.json) | 340.27 | 10.77 | 1,740.00 | 747,536 | 956,272 |
| Start | [Optimized](after.json) | 227.51 | 2.45 | 1,635.90 | 658,944 | 878,720 |
| Frozen `c15c933546…` | [Start](frozen-before.json) | 228.70 | 7.50 | 1,357.47 | 839,008 | 1,028,288 |
| Frozen | [Main](main-frozen.json) | 231.97 | 7.67 | 1,353.47 | 872,976 | 1,060,336 |
| Frozen | [Optimized](frozen-after.json) | 159.23 | 1.98 | 1,262.43 | 496,304 | 734,528 |

The smaller pre-merge project saved 11.9% in peak RSS and 8.1% including post-link. On the frozen input the savings over the merged producer were 43.1% and 30.7%. V8 module compilation on this input took 1.21 ms versus 0.98 ms on main, outside the margin calculated from those local main samples. Process medians were 1.23, 0.83 and 1.21 ms. This result is within the original V-524 allowance. The merged project itself improved from 1.34 to 1.13 ms in this phase.

The [clause migration](../selfhost-regression/README.md#clause-syntax-migration) converts 403 conditionals in the in-memory Git archive at `e8e93759`. It retains both digests, verifies the same historical producer on the corrected input, and uses the original [reference](../selfhost-regression/baseline.json) for every limit and dispersion estimate. V-524 measured peaks of 525,856 and 731,744 KiB. The new three-process release peak is 2,784 KiB higher than that historical measurement.

Both independent default gates passed on the first round. The [full gate](full-gate.json) passed 32 of 32 comparisons, including the V8 and Wasmtime applications, with peaks of 490,800 / 737,168 KiB. The [compiler-only gate](compiler-gate.json) passed 21 of 21 at 490,720 / 734,816 KiB. The three-process record above is separate from both gates.

## Editor workload

The [editor samples](editor.json) use the same language server at both revisions. The compiler front end, host transfers and SDK analysis behind it changed. The workspace has 1,100 leaf modules with 90 functions each and one entry module. The [editor runner](../../../../tests/performance/scripts/language-server.mjs) compares diagnostics and hover content with clean analysis after each edit. Interactive tests apply a rename, introduce an unresolved name and then repair it.

| Median across three processes | Main | Optimized |
| --- | ---: | ---: |
| Initial analysis, ms | 1,263.59 | 991.12 |
| Clean analysis, ms | 1,190.06 | 919.97 |
| Analysis after edit, ms | 26.26 | 19.58 |
| Hover, ms | 0.220 | 0.265 |
| Process peak including clean analyses, MiB | 2,882.64 | 2,685.61 |
| Rename, ms | 61.48 | 26.74 |
| Apply, ms | 6.70 | 6.08 |
| Report error, ms | 96.04 | 48.20 |
| Repair, ms | 32.75 | 18.70 |
| Retained heap after 15 edits, MB | 499.31 | 369.05 |
| Heap immediately after close, MB | 22.59 | 27.91 |

The first pair ran during the baseline and final measurements. Two more pairs ran in reverse and then forward order. The regular timing comparison takes five edits per process. Interactive and retained runs take 15 each. Hover was 0.045 ms slower in this sample.

Weak handles can keep uploaded sources live until the end of a JS job. In an additional diagnostic (`turns` in the samples), the workspace and open document map stayed reachable while the runner repeated its double collection after each of two `setImmediate` callbacks. The optimized process used 27.97 MB immediately after close, 23.06 MB after one turn and 23.03 MB after two. Main used 22.58, 22.65 and 22.62 MB respectively.

## Incremental SDK workload

The [incremental runner](../../../../scripts/selfhost/incremental.mjs) also exercised the packaged compiler on **its own current sources**, a larger input than the fixed main project. It rotated the seed and new compiler, cached and fresh policies, and unchanged and alternating edits. Across five projects it verified 60 cold samples, 1,944 warm builds and 396 check-only calls, excluding warmups. Cached results matched the corresponding fresh output. The [complete run](incremental.json) includes both producers and every cache policy.

| Edited project, optimized producer | Check ms | Bodies checked | Debug ms | Voyd ms | Release ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tiny | 0.14 | 1 | 0.25 | 0.26 | 1.69 |
| Current compiler | 0.78 | 1 | 11.36 | 3.39 | 2,035.51 |
| Workspace with 500 leaves | 0.90 | 1 | 1.23 | 1.24 | 2.28 |
| 1,000 declarations, same width | 0.34 | 1 | 0.58 | 0.79 | 2.00 |
| 1,000 declarations, shifted | 5.75 | 501 | 6.54 | 6.51 | 7.83 |

The compiler edit changes instructions and needs a fresh release optimization. Rebuilding this project at the Voyd level without reuse took 273.14 ms. Unchanged calls varied from 0.59 to 10.33 ms in that rotation, with a 6.44 ms median. An unchanged call can still need a new module and artifact after a collection.

Both declaration cases change the result of function 500. In the shifted case a space moves the remaining source positions. The compiler conservatively rechecked the suffix in that case. Both Voyd builds emitted two bodies. A possible next step is to share the [editor's position checks](journal.md#refresh-callers-of-displaced-positional-functions) with the checked body cache, keeping full invalidation for changed dependencies.

## Tradeoffs and checks

- Each producer must reproduce its own outputs. Linked code and runtime layout differ between revisions. The pinned seed, compiler written in Voyd, analysis module and both runtime objects bootstrapped successfully. Stages 2 and 3 matched byte for byte. Wasmtime independently reproduced the 2,884,156-byte compiler.
- Instruction changes still pay for Binaryen in release mode. [Reducing inlining](journal.md#check-post-link-inlining-against-both-execution-engines) made post-link faster but slowed generated programs, so the release inlining limits stayed in place. V8 and Wasmtime bytecode, ray and mixed HTTP programs were within the original guardrails. Small differences in HTTP latency are sensitive to the local environment.
- Most checks for cache eligibility are conservative. An edit can require a new image, a complete semantic check or both. See the [journal](journal.md) for differential tests, rejected variants and incremental fallback cases. The [conformance manifest](../../../../tests/conformance/manifest.json) covers effect propagation, overload fallback and nested snapshot behavior.

## Reproduction

Measurements used an Apple M5 Ultra, macOS (Darwin 27.3.0, arm64), Node 26.15.1, V8 14.6.202.34-node.59, npm 11.21.3, Rust 1.99.1 and Wasmtime 51.0.0. Use the [native prerequisites](../../../../native/README.md) and a quiet machine with loopback access. Run from the repository root with the source revisions present in Git.

```sh
npm ci
npm run build
npm run bootstrap:selfhost
npm run bench:regression -- --out apps/benchmarks/out/full-gate
npm run bench:regression -- --compiler-only --out apps/benchmarks/out/compiler-gate
npm run bench:regression -- --record --source 9dc08a8b5b72172fb3beb873ec0c071177237772 --out apps/benchmarks/out/main
npm run bench:regression -- --record --source 2f7922e35393042e38a474cac93488682d007d3f --out apps/benchmarks/out/start
npm run bench:regression -- --record --source e8e93759533730c284f1cf320c78a5ace759c45c --out apps/benchmarks/out/frozen
node --expose-gc scripts/selfhost/retained-memory.mjs --edits 300 --input apps/benchmarks/out/main/request.json
npm run bench:incremental
```

Record each side on its own checkout. For the two older producers on the migrated archive, copy `scripts/selfhost/regression.mjs`, `scripts/selfhost/regression-policy.mjs` and the [syntax control](../selfhost-regression/clauses.json) from this revision. Those three files account for the dirty markers. The main retention run also used the new diagnostic from the ignored build directory with adjusted import paths. Compare producer hashes with the clean runs. Neither older compiler needs changes to its sources.

The [compiler runner](../../../../scripts/selfhost/regression-compiler.mjs) alternates uncached full builds and retained edits, verifies both output hashes and records seven calls per case after three warmups. It measures the uncached release pass separately, checks against a full release build and records three calls after two warmups. The three-process reports use medians of within-process medians. Gate runs follow the [existing repeat policy](../selfhost-regression/README.md). Reports retain the original values, hashes, settings, rounds and decisions with whitespace compacted.

For the editor comparison use each producer with these settings.

```sh
export VOYD_LS_PERF_LEAF_COUNT=1100 VOYD_LS_PERF_FUNCTIONS=90
VOYD_LS_PERF_EDIT_RUNS=5 npm run bench:editor --workspace @voyd-lang/performance-tests
export VOYD_LS_PERF_EDIT_RUNS=15
node --conditions=voyd-source --import tsx tests/performance/scripts/language-server.mjs --interactive
node --expose-gc --conditions=voyd-source --import tsx tests/performance/scripts/language-server.mjs --retained
```

To verify the recorded gate decisions without rerunning a benchmark, use the policy from the measured revision.

```sh
node --input-type=module <<'NODE'
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { compare, summarize } from "./scripts/selfhost/regression-policy.mjs"
const load = name => JSON.parse(readFileSync("apps/benchmarks/results/" + name + ".json"))
const baseline = load("selfhost-regression/baseline")
const control = load("selfhost-regression/clauses")
for (const name of ["full-gate", "compiler-gate"]) {
  const run = load("compiler-memory/" + name)
  assert.deepEqual(summarize(run), run.metrics)
  const results = compare(baseline, run, { control })
  assert.deepEqual(results, run.comparison)
  assert(results.every(r => r.verdict === "pass"))
  console.log(name, results.length, "passed")
}
NODE
```
