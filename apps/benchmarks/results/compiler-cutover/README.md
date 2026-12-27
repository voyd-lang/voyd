# Compiler cutover

On 2026-12-27 the default Voyd SDK built the frozen compiler in 224 ms and
rebuilt a one-file edit in 7.5 ms. The last default TypeScript SDK
(`e5bca588`) took 859 ms and 825 ms respectively. Both ran on the same
Apple M5 Ultra, Darwin 27.3.0, Node 26.15.1 and V8 14.6.202.34-node.59.
See [raw samples](samples.json) and [reproduction steps](reproduce.md).

## What an SDK caller sees

Each SDK compiled the same [frozen sources](../selfhost-regression/README.md)
from `e8e93759` at `optimizationLevel: "voyd"`. Each of three processes per
SDK alternated ten uncached builds with ten builds in a retained session.
The retained input alternated between the original and a
[one-file edit](../../../../scripts/selfhost/compiler-edit.mjs). Every result
matched its own SDK's uncached bytes. The two inputs produced distinct
modules. We dropped the first three samples of each series, then took the
median of process medians. Peak memory includes setup and both instances.

| Measurement | TypeScript SDK | Voyd SDK |
| --- | ---: | ---: |
| Full build, ms | 858.86 | 223.88 |
| Edit, ms | 825.06 | 7.47 |
| Process peak, KiB | 1,046,944 | 743,152 |

A separate process rotated through both SDKs and two optimization levels
with compiler caching disabled. Build time includes the SDK's Binaryen pass
in release mode. Small inputs used 20 builds with eight warmups, the
compiler used 12 with four warmups. Execution medians exclude the first
36 of 72 calls on the first module per configuration. Validation outside
the timer checked all four [bytecode](../../selfhost/compiler.voyd) results,
including the 4,096-binding workload, and every byte of each 320 × 180
[ray](../../voyd/ray.voyd) frame against [JavaScript](../../javascript/ray.mjs)
for alternating phases 0 and 1.

| Input | Level | TS build, ms | Voyd build, ms | TS output, bytes | Voyd output, bytes | TS run, ms | Voyd run, ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Bytecode | voyd | 49.97 | 8.50 | 88,704 | 45,777 | 1.019 | 0.917 |
| Bytecode | release | 104.20 | 39.09 | 89,921 | 47,527 | 0.943 | 0.885 |
| Ray | voyd | 42.62 | 6.68 | 36,820 | 18,668 | 8.418 | 7.993 |
| Ray | release | 62.53 | 16.99 | 33,819 | 16,454 | 8.192 | 5.152 |
| Compiler | voyd | 925.78 | 242.94 | 6,594,888 | 1,724,406 | — | — |
| Compiler | release | 3,111.19 | 1,597.73 | 7,015,377 | 2,176,772 | — | — |

## What changed since the earlier Voyd compiler

The [existing regression check](../selfhost-regression/README.md) compares
two **Voyd** compilers. The [full run](regression.json) passed 30 of 32
comparisons across three rounds. The dirty revision records the pending cutover patch.
The `producer` hashes identify the measured compiler, analyzer and runtimes.

| Measurement | Frozen reference | Cutover |
| --- | ---: | ---: |
| Full build, ms | 235.94 | 223.46 |
| Edit, ms | 175.85 | 7.62 |
| SDK post-link, ms | 1,367.21 | 1,356.49 |
| WasmGC constructions | 9,187,319 | 8,776,391 |
| Process peak before post-link, KiB | 525,856 | 742,320 |
| Process peak including post-link, KiB | 731,744 | 938,000 |

All generated program checks passed. These measurements use the regression
runner's fixed paths, release artifacts and heap settings. V8 and Wasmtime
51.0.0 ran the same Wasm for each workload. HTTP batches each contained
24,000 requests with eight connections.

| Workload, ms | V8 reference | V8 cutover | Wasmtime reference | Wasmtime cutover |
| --- | ---: | ---: | ---: | ---: |
| Bytecode | 0.863 | 0.872 | 2.073 | 2.073 |
| Ray | 5.206 | 5.214 | 7.585 | 7.578 |
| Mixed HTTP batch | 328.89 | 337.34 | 297.18 | 302.07 |
| Mixed HTTP p95 | 0.198 | 0.208 | 0.207 | 0.215 |

Both peak memory checks failed. The increase was present before retirement.
Peak RSS includes V8 allocation and collection behavior, retained analysis
and host memory. Fewer executed allocations do not establish a smaller
peak. [V-532](https://linear.app/voyd-lang/issue/V-532) tracks the
investigation. The original input, tolerances and baseline are unchanged.
See [editor analysis](../editor-analysis/README.md) for interactive workloads.

## Compatibility checks

We ran both built SDKs against the same
[manifest](../../../../tests/conformance/manifest.json) in `none`, `voyd`
and `release`. Each pass covered 209 project pairs and 417 expectations.
The Voyd SDK passed all 417 at each level. Both compiled 31 projects and
rejected 175. All 198 common executions per level agreed, including traps,
four host scenarios and eight ordered interactions.

- Two more projects now compile with unsigned operations and `finally`.
  Those features account for 63 expectations the old compiler missed per
  pass. The remaining difference is a
  [cycle through a captured mutable value](../../../../tests/conformance/cases/modules/initializer-storage-cycle.voyd)
  that the old compiler allowed. Independent cases cover a
  [real callback cycle](../../../../tests/conformance/cases/modules/initializer-callback-cycle.voyd)
  and [unused callbacks and unselected witnesses](../../../../tests/conformance/cases/modules/initializer-targets.voyd).
- Outside the new syntax, shared rejections agreed on code, phase and severity.
  Message text differed in 104 projects and span selection in 25. The
  manifest checks source ranges and required names. Replaying 72 parser
  and 77 linker inputs from the old unit tests also gave the same decisions
  and codes, with ten differences in linker spans.
- We compared serialized contracts after normalizing set order and omitted
  false mutability flags. Capability and operation IDs, requirements,
  externals and per-entry inspections agreed. Four projects spelled types
  or effects differently in export metadata. One operation displayed a
  tuple result with `#tuple`. Use [SDK queries](../../../../packages/sdk/README.md)
  for capabilities and grants.
- The sum of distinct mapped source positions per common release project
  fell from 4,628 to 1,680. The Voyd emitter marks calls, checked operations
  and return expressions. The [code generation tests](../../../../packages/compiler/selfhost/__tests__)
  check exact instruction offsets for constants and locals. Both SDKs
  recovered the same three stack locations across modules with CRLF and
  Unicode input at all three levels.

A clean build from [v1](../../../../packages/compiler/selfhost/seed/README.md)
produced identical stages 2 and 3. A temporary v2 candidate from `045b6d51`
and a recovery build from the restored v1 lock reproduced the same compiler,
analysis module and both runtime objects. The release lock stays on v1.
The [migration guide](../../../../packages/compiler/README.md) maps the
retired entry points to the SDK.
