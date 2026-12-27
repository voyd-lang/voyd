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

The trial compiler reached a byte-identical fixed point at 1,789,709 bytes. Compiling the unchanged sources through that trial reproduced the original 1,787,745 bytes. The checked-in compiler stays buildable from the earlier subset until the new seed is pinned.
