# Closed types and specializations

## Isolated compiler trials

Before the migration, independent builds of the checker were tested against the [V-524 project](../selfhost-regression/README.md) at `e8e93759`. Each build compiled the same source archive and alternating edit to a comparison in `source.voyd`. The producer order rotated. These V8 timings are medians of ten warm samples after five warmups per producer. The allocation column counts executed WasmGC construction instructions during a full build. It includes the compiler and its runtime, excludes the host and measures neither bytes nor retained memory.

| Producer or change to V-528 | Full ms | Edit ms | Semantics ms | Constructions |
| --- | ---: | ---: | ---: | ---: |
| V-524 baseline producer | 233.98 | 176.92 | 98.07 | 9,187,319 |
| V-528 at `9fe8c0b9` | 237.69 | 181.40 | 104.84 | 9,271,546 |
| Intern nominal symbols | 238.67 | 180.85 | 104.98 | 9,253,696 |
| Dense descriptors with an integer name index | 236.39 | 181.95 | 104.63 | 9,340,589 |
| Read stored arguments in unification | 237.74 | 182.00 | 105.01 | 9,255,329 |
| All three | 235.70 | 179.39 | 102.99 | 9,311,679 |

The dense index initially increased allocations. Every hit on a packed integer dictionary boxed its result before the caller unboxed it. A second isolated trial compared a direct integer load with the boxed path. Every trial compiler reproduced V-528 byte for byte when given its original sources and runtime. Older runtime objects still use the boxed path.

| Second trial | Full ms | Edit ms | Semantics ms | Constructions |
| --- | ---: | ---: | ---: | ---: |
| V-528 | 238.44 | 179.57 | 105.23 | 9,271,546 |
| Direct integer load | 236.23 | 180.62 | 103.24 | 9,113,812 |
| All three with direct load | 234.50 | 179.04 | 102.17 | 9,080,664 |

Small differences in individual timings were within run-to-run variation. The construction counts and subsequent measurements favored using all three together. The final checker also resolves method headers after binding imports and indexes type and function specializations by declaration and argument handles. A packed first-argument bucket avoids copying a dictionary during speculative checks. The lookup compares the full ordered suffix and declaration, including multiple applications with a shared prefix.

## Reproduce the kernels

From the repository root with the SDK built, run

```sh
npm run bootstrap:selfhost
node --conditions=voyd-source --import tsx scripts/selfhost/identities.mjs
npm run bench:regression
```

The [benchmark](../../voyd/identities.voyd) uses the checkout’s [specialization index](../../../../packages/compiler/selfhost/src/specializations.voyd) and name parser. Each entry constructs the same 64 applications and executes 4,096 iterations. Half the equality comparisons succeed. Each declaration and first-argument pair has two distinct tails. The [driver](../../../../scripts/selfhost/identities.mjs) verifies answers and allocation counts on both hosts, then measures uninstrumented calls. The [raw results](results.json) include compiler, source and Wasm digests. Times are median microseconds per call over 51 samples after 20 warmups. Shared setup costs are included.

| Operation | V8 μs | Wasmtime μs | Constructions |
| --- | ---: | ---: | ---: |
| Lookup by name | 456.42 | 732.58 | 3,534 |
| Lookup by handle | 55.21 | 153.54 | 3,534 |
| Equal spellings | 122.08 | 351.71 | 3,534 |
| Equal handles | 48.33 | 154.63 | 3,534 |
| Split a type spelling | 406.75 | 1104.79 | 19,919 |
| Read stored arguments | 44.42 | 164.83 | 3,534 |
| Substitute open parameters and look up the result | 1294.67 | 4804.79 | 89,553 |
| Build a closed name and look it up | 570.04 | 1689.17 | 28,110 |
| Build and hash an argument vector | 657.04 | 2994.63 | 56,782 |
| Look up a stored specialization | 265.96 | 846.08 | 3,534 |

The loop that constructs a new vector for each lookup allocates more and runs more slowly than rebuilding a closed name on both hosts. Reusing an index with a checked suffix avoids those constructions. Substitution of an open pattern still needs bindings. A cached specialization lookup requires resolved arguments, so it cannot replace that step in every context.

## Integrated result

The compiler at `95bfff496b8f699bdb89c5a562ff11f758d4d66f13b4145f13de950fe0251f61` reproduced its 1,971,931 bytes on both V8 and Wasmtime. With the previous runtime object, the V-528 and V-529 producers emitted identical modules from both source trees. Across 410 conformance builds, all diagnostics, analysis, inspection, operations, requirements and cost reports agreed. The three optimized programs that gained the direct dictionary load changed Wasm bytes.

In a separate 15-pair comparison after five warmups, V-528 and V-529 alternated on the frozen input in one V8 process. The percentage is the median of the paired changes. Some work moved from semantic analysis to resolution.

| Phase | V-528 median ms | V-529 median ms | Paired change |
| --- | ---: | ---: | ---: |
| Full | 235.83 | 226.33 | −4.3% |
| Edit | 179.44 | 170.61 | −5.0% |
| Resolve | 8.77 | 10.56 | +16.5% |
| Semantics | 103.68 | 95.14 | −8.4% |

The three-round V-524 regression run passed 30 of 32 checks, including all generated programs. Full builds took 226.02 ms, edits 169.85 ms and post-link 1,355.57 ms. The frozen project emitted 1,724,354 bytes. It executed 8,759,499 WasmGC constructions, 5,354 whole-table copies and 146,841 copied entries. Peak live dictionary storage was 16,267,168 bytes and total dictionary allocation was 17,744,928 bytes.

Keep the checked ID construction separate from the table read. Passing a constructor call after the table argument required a snapshot to preserve evaluation order. The trial with that snapshot copied 204,365 entries. The [checker test](../../../../scripts/testing/selfhost.test.ts) checks for that copy and the direct load.

Both peak process memory checks exceeded the unchanged thresholds. These fresh-process controls used the same SDK and project. The two controls are single runs, while the V-529 peaks are medians of three. V-528 already exceeded the V-524 peaks. The variation between processes precludes claiming a reduction in resident memory.

| Producer | Before post-link, KiB | Through post-link, KiB |
| --- | ---: | ---: |
| V-524 recorded | 525,856 | 731,744 |
| V-524 control | 527,952 | 732,912 |
| V-528 control | 704,576 | 896,048 |
| V-529 | 697,408 | 891,456 |
