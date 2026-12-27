# Cleanup cost

Run `node scripts/selfhost/cleanup.mjs --before path/to/previous-stage` after a build and bootstrap. The optional directory contains the previous stage 3 compiler and runtime objects. The [driver](../../../../scripts/selfhost/cleanup.mjs) compiles the [same control source](../../voyd/cleanup.voyd) with each compiler. The new language cases run beside their handwritten controls in a second module. The [Wasm reply loop](../../wasmtime/cleanup.wat) checks every request and returns one immediately, isolating the cost of suspending and resuming from network and scheduler latency.

The [three runs](finally.json) used Node 26.15.1 on an Apple M5 Ultra and Wasmtime 51 with the copying collector. Each number below is the median of three fresh processes, each measuring 101 calls after 100 warmups. The runner separately counts executed WasmGC construction instructions and checks both engines against the expected answer. Counts include three arrays initialized at module startup.

| Work per call | V8 µs | Wasmtime µs | Constructions |
| --- | ---: | ---: | ---: |
| Handwritten, 50,000 restorations | 24.54 | 15.38 | 3 |
| Synchronous `finally`, 50,000 restorations | 24.58 | 15.38 | 3 |
| Handwritten, 500 waits | 8.83 | 29.92 | 4,007 |
| Suspended `finally`, 500 waits | 33.75 | 90.83 | 12,508 |

The synchronous loop uses locals and branches. The driver checks its generated instructions for guards, continuation calls and allocations. Its count matches zero iterations. A potentially panicking body keeps a guard. The suspended case pays for borrowed closures, a pending outcome and their environments. The [resource fixture](../../../../tests/conformance/cases/effects/finally.voyd) checks the order of multiple waits, failure data and cancellation against real host drivers.

For the control without finalizers, the old stage from `11936c06` and the new stage produced identical disassembly and counts. The module grew from 15,348 to 15,383 bytes. The new runtime includes the pending outcome type even when cleanup exports are absent. The median for 500 waits was 10.46 versus 9.62 µs on V8 and 29.58 versus 29.67 µs on Wasmtime. The handwritten scalar timings varied with process order, so the table compares entries in the same module. The [fixed compiler workload](../selfhost-regression/README.md) recorded 9,256,476 constructions, 0.75% above its pinned count. Timing and count checks passed. One three-process run exceeded the RSS threshold, with medians of 682,304 KiB before post-link and 875,552 KiB afterwards. Five alternating old/new pairs of the same compile and edit loop produced the following pre-link peaks in KiB.

| Stage | Pair 1 | Pair 2 | Pair 3 | Pair 4 | Pair 5 | Median |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 686,128 | 540,848 | 597,168 | 724,208 | 692,560 | 686,128 |
| With cleanup support | 534,336 | 517,680 | 517,504 | 716,272 | 681,232 | 534,336 |

Both stages show substantial variation in process peaks. The paired measurements do not establish a repeatable memory increase or saving. A second run of the unchanged gate passed at 531,536 KiB before post-link and 742,624 KiB after it.

## Compiler trial

Before changing the supported bootstrap subset, a trial replaced the call to `restore(~b, prior)` in `branches.voyd` with this in-memory variant of the arm check.

```voyd
    let value = try
      let checked = check(~w, ~b, e: arm, want: hint_type, discard: ignore)
      if reachable and checked.ty != "never":
        changed(~writes, b, after: before.mark)
      checked
    finally:
      restore(~b, prior)
```

The trial compiler reached a byte-identical fixed point at 1,789,709 bytes. Compiling the unchanged sources through that trial reproduced the original 1,787,745 bytes. That trial used an in-memory change while the seed still required the earlier language subset.

## Compiler adoption (V-528)

The compiler now uses the [pinned seed](../../../../packages/compiler/selfhost/seed/current.json). The [block checker](../../../../packages/compiler/selfhost/src/semantics.voyd) and [loop binder](../../../../packages/compiler/selfhost/src/branches.voyd) restore the previous scope and visible local count. Slot allocation, recorded returns, diagnostics and writes to existing locals survive. Branches and match arms restore provisional refinements before merging writes from reachable paths. The per-arm false path still feeds the next condition. Overload and loop previews operate on copies and publish only the intended results.

The [checker test](../../../../scripts/testing/selfhost.test.ts) uses the same body after a partially bound pattern fails. It checks the diagnostic and its source span, reuses the name inside an early-returning block, and recovers the enclosing argument. Nested finalizers restore visible counts in order on both propagated failure and abandonment. The checker itself is synchronous. The test introduces the resumable operation in a caller with the same scope state.

The test also examines the Wasm for the block, loop and match checkers. The protected body runs inline. A [panic guard](../../../../packages/compiler/selfhost/src/runtime/finalizers.voyd) keeps a target and its captured arguments in the existing frame fields. Ordinary exits pop the guard and call cleanup directly. There is no first-class closure, argument wrapper around the captures or saved continuation for the body. The frame and captures still allocate. Suspended cleanup uses the same argument representation when unwinding. Cost reports distinguish this avoided closure from retained captures.

The [frozen compiler workload](../selfhost-regression/README.md) emitted identical 1,724,388-byte programs before and after the change. The compiler itself grew from 1,923,074 to 1,948,240 bytes. WasmGC constructions went from 9,185,053 to 9,271,546 (+0.94%). The table probe recorded 5,416 copies and 150,499 entries. After five warmups, 15 alternating pairs of V-527 and V-528 on Node 26.15.1 produced these medians in milliseconds. The last column is the median of the individual paired changes.

| Measurement | V-527 | V-528 | Change |
| --- | ---: | ---: | ---: |
| Full build | 233.53 | 237.65 | +2.2% |
| One-file edit | 175.62 | 180.30 | +2.5% |
| Parse | 44.41 | 44.65 | +0.5% |
| Semantic analysis | 97.90 | 104.00 | +6.4% |
| Optimization | 20.70 | 20.60 | −0.2% |
| Emission | 12.51 | 13.33 | +2.6% |

All timing and deterministic checks passed against the V-524 reference. Process peaks exceeded its thresholds at 714,096 KiB before post-link and 898,656 KiB afterwards. In five additional pairs of fresh processes running the same build and edit loop, pre-link peaks ranged from 651,200 to 723,728 KiB for V-527 and 579,104 to 749,520 KiB for V-528. The medians were 719,040 and 638,304 KiB respectively. The previous compiler also exceeded the reference. These process peaks do not establish a memory improvement.

The V8 and Wasmtime cleanup controls still recorded three startup constructions for both scalar loops. The 500 suspended cleanups used 11,508 constructions, down from 12,508 because resumption can pass the captures directly. All 410 conformance compilations retained their diagnostics, analysis, public operations and requirements. Only the two builds of the finalizer fixture changed Wasm and cost reports. Each now reports six avoided closures.
