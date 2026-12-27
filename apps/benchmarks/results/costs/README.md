# Checking the compiler cost report

Rebuild once, then compare normal and explained SDK calls on the same stage.

```sh
npm run build
npm run bootstrap:selfhost
node apps/cli/bin/vt.js inspect apps/benchmarks/voyd/costs.voyd --costs --opt-level voyd
node apps/cli/bin/vt.js inspect apps/benchmarks/selfhost/compiler.voyd --costs --opt-level voyd
node scripts/selfhost/costs.mjs
node scripts/selfhost/allocations.mjs
```

The first two commands after the build only compile. Add `--json` to get UTF-16 spans, function names, types, reasons and related locations. The [comparison script](../../../../scripts/selfhost/costs.mjs) executes separate instrumented programs. The [allocation probe](../../../../scripts/selfhost/allocations.mjs) counts executed WasmGC construction instructions in an independent closed rebuild.

## One snapshot, two outcomes

Selected output for [the small example](../../voyd/costs.voyd), with paths and carets omitted for space.

```text
3:15  [avoided snapshot] src::costs::size (Dict<String,i32>) No snapshot helper remains after lowering. Read-only uses can borrow stable inputs.
9:15  [emitted snapshot] src::costs::snapshot (Dict<String,i32>) A read from a writable place must preserve its value across later changes.
9:15  [possible copy] src::costs::snapshot (Dict<String,i32>) The later call takes a mutable loan. A write to shared storage may copy it.
11:5  possible later write
15:3  [emitted escape] src::costs::increment (#fn<#row,i32,i32>) The result passes this value to the caller.
15:3  [emitted closure] src::costs::increment (#fn<#row,i32,i32>) The first-class function needs a closure object with 1 captured value.
15:15 captured here
34:15 [emitted boxing] src::costs::items (Array<src::costs::Item>) No packed layout was proven for src::costs::Item across all uses. Elements use reference slots.
35:16 [avoided boxing] src::costs::items (Array<i32>) The element layout is known. Packed i32 storage avoids per-element boxes.
45:34 [emitted suspension] src::costs::waiting (i32) The callee src::costs::pause uses the resumable calling convention.
43:1  callee
```

The helper at line 9 marks the table shared. Both calls below reach it. Only one reaches the write at line 11. The runtime counters agree.

| Argument | Result | Full table copies | Entries copied | Table bytes allocated |
| --- | ---: | ---: | ---: | ---: |
| false | 11 | 0 | 0 | 128 |
| true | 12 | 1 | 1 | 256 |

V8 and Wasmtime agreed on the construction counts for all four scalar entries. The closure at line 15 escapes through a return. Calling `captured(41)` executed six `struct.new`, one `array.new_default` and two `array.new_fixed` instructions. Those totals include the runtime invocation machinery. Both `direct(41)` and the inlined cleanup in `scoped(41)` executed zero of those instructions. All three instances ran three `array.new_data` instructions at initialization. The report has no closure site in `scoped`.

## Symbol table inside a compiler

In [the small-language compiler](../../selfhost/compiler.voyd#L162), the emitter recursively reads the symbol table while appending to a separate code buffer.

```text
162:36 [avoided snapshot] src::compiler::compile (Dict<String,src::compiler::Binding>) The mutable arguments refer to disjoint places. The call borrows this input without a snapshot.
163:16 [avoided snapshot] src::compiler::compile (Dict<String,src::compiler::Binding>) The read uses the original storage directly. There is no snapshot at this argument.
```

With the existing corpus generator and seed 17, the output digests matched the independent recurrence. Preallocation kept growth events at zero.

| Bindings | Full table copies | Entries copied | Table bytes allocated | Digest |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 0 | 0 | 40,960 | -493192948 |
| 2,048 | 0 | 0 | 81,920 | -808647091 |
| 4,096 | 0 | 0 | 163,840 | -1204783931 |

## Reporting overhead

Node 26.15.1, Apple M5 Ultra, Voyd optimization, compiler cache disabled. Alternate plain and explained builds after three warmup pairs. The medians cover the SDK call, including guest transfer. Instrumentation, execution, CLI formatting and optional Binaryen work are outside the interval. Each pair produced identical Wasm bytes. The full compiler result also equaled the stage used to build it.

| Input | Pairs | Plain | Explained | Difference | Report rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small example | 31 | 7.01 ms | 7.19 ms | +0.18 ms | 12 |
| Symbol-table benchmark | 31 | 8.63 ms | 9.04 ms | +0.40 ms | 53 |
| Voyd compiler | 9 | 276.77 ms | 349.83 ms | +73.06 ms | 8,650 |

A second run against the built SDK measured differences of −0.14 ms, +0.27 ms and +64.88 ms respectively. The sign change for the smallest input illustrates the noise at this scale.

With reporting disabled, the initial frozen compiler comparison exceeded the timing limits (262.65 ms full, 197.20 ms edit). Fifteen alternating pairs against the prior stage on the same input gave median paired changes of −0.6% and −0.5%. Both stages emitted identical bytes. A fresh comparison against the unchanged [pinned baseline](../selfhost-regression/README.md) passed at 248.90 ms full and 184.97 ms edit. The construction count increased by four on that input, from 9,256,476 to 9,256,480.

The separate closed rebuild at compiler digest `244a9ced70d6` ran 9,837,435 construction instructions at 2,064 static instruction sites and reproduced the same bytes. A report row is a lowering decision. One row may run many times or never. A boxed layout can hold existing references. An escape describes where a value goes. Neither establishes an allocation count.

Reports describe the Voyd emitter input before Wasm post-link and engine optimization. Related writes follow explicit local and field paths in evaluation order, including mutable arguments forwarded through direct calls. They conservatively include opaque mutation and can miss relationships through dynamic aliases, a different iteration or an escaping value. Runtime sharing, branch outcomes and host behavior determine actual costs.
