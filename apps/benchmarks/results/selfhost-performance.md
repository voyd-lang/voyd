# A small compiler as a self-hosting workload

This report records the original compiler. See the [follow-up measurements](selfhost-optimizations.md) for the five compiler changes, two adjustments to Binaryen, their compile-time costs and the performance of the unchanged Voyd program after optimization.

**The first thing to fix is repeated copying of the symbol table.** The Voyd implementation copies a growing dictionary on every declaration even though it retains no earlier version. In a module with 4,096 bindings this adds up to 8,386,560 copied entries. Switching between Wasmtime JIT and AOT leaves this work in place.

## End-to-end time

Warm milliseconds per module, from source through execution. Lower is faster.

| Target | 1,024 bindings | 2,048 | 4,096 | 4,096 relative to JS |
| --- | ---: | ---: | ---: | ---: |
| Rust release | 0.125 | 0.243 | 0.480 | 0.37× |
| JavaScript on Node | 0.347 | 0.690 | 1.298 | 1.00× |
| Voyd on V8 | 2.414 | 7.069 | 22.422 | 17.28× |
| Voyd on Wasmtime JIT | 8.300 | 25.850 | 93.057 | 71.71× |
| Voyd on Wasmtime native AOT | 8.260 | 25.776 | 93.110 | 71.76× |

Quadrupling the number of bindings increased time 3.7× for JS, 3.8× for Rust, 9.3× for Voyd on V8 and about 11.2× for Voyd on Wasmtime. On the largest module, Voyd on V8 took 46.7× as long as native Rust. Voyd on Wasmtime took about 194× as long. The JS process medians for this size ranged from 1.30 to 1.41 ms. The JS mean across all 128 measurements was 1.48 ms. Using means still leaves a 15.3× gap on V8.

**AOT helped startup.** On the largest case the median time to prepare the Wasmtime engine, module and instance fell from 22.88 ms JIT to 0.58 ms AOT. The first full invocation after loading source took 112.21 and 112.94 ms respectively. Warm medians differed by less than 0.1%. V8 took 0.24 ms to create the module and instance and 41.86 ms on the first call. V8 can defer compilation. These are in-process times and exclude process launch, file reads and source transfer.

## What the compilers do

The [Voyd](../selfhost/compiler.voyd), [JS](../selfhost/compiler.mjs) and [Rust](../selfhost/compiler.rs) implementations process the same source strings. A group in the first module starts like this.

```text
let term0 = (73 + 658) * 23 - 99;
let low0 = term0 < 73;
let mix0 = 73 + term0 * 99 - 658;
let acc0 = low0 ? mix0 + 23 : term0 - 73;
```

Every group binds four new names. Later groups refer to the previous result and a pseudorandom earlier result. The language has immutable module-level bindings, signed wrapping 32-bit integers, booleans, arithmetic, comparison and an eager selection operator. Expressions have no side effects. Every compiler performs these steps on every full invocation.

1. Scan ASCII source into tokens including identifier text and decimal literal values.
2. Parse parentheses, precedence, left-associative binary operators and selection into an indexed AST.
3. Walk each expression in postorder, look up names, reject duplicates and undefined references, check operand and branch types, assign local slots and emit stack instructions.
4. Execute the bytecode with a value stack and local slots. Fold every stored value into a wrapping digest so even intermediate bindings affect the result.

The [generator](../selfhost/corpus.mjs) computes expected results directly from the recurrence without parsing or interpreting code. Each process checks both inputs at four stopping points. The two largest sources contain 170,216 and 170,222 bytes. Each produces 45,056 tokens, 25,600 expression nodes and 29,696 instructions. The expected digests are 1,067,340,572 and 580,932,652. All preflights, warmups, timed outputs and profile runs matched.

This models repeated compilation from resident source, including allocation, recursion, string-keyed symbol lookup and a bytecode backend. It covers valid shallow expressions in one flat scope. It does not predict the cost of multi-file loading, recovery from errors, generic inference, effects, optimization or emitting Wasm for Voyd itself.

## Where the time goes

Each column is a separate run from source through the named stage, in milliseconds at 4,096 bindings. Subtracting adjacent columns estimates incremental work. Allocation lifetimes, JIT decisions and GC can change between runs.

| Target | Tokens | AST | Checked bytecode | Full run |
| --- | ---: | ---: | ---: | ---: |
| Rust | 0.097 | 0.168 | 0.453 | 0.480 |
| JavaScript | 0.338 | 0.501 | 1.254 | 1.298 |
| Voyd on V8 | 1.520 | 2.858 | 19.482 | 22.422 |
| Voyd on Wasmtime JIT | 7.588 | 20.855 | 85.653 | 93.057 |
| Voyd on Wasmtime native AOT | 7.565 | 20.721 | 85.635 | 93.110 |

The largest jump is between parsing and checked bytecode. Resolution, type checking and emission add about 16.6 ms on V8 and 65 ms on Wasmtime. This gap matters even for a compiler that never executes the code it emits.

### Why a read leads to copying

The [argument planner](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/semantics/arguments.ts) preserves values if subsequent argument evaluation or a mutable parameter might change them. In this workload it emits a snapshot before both of these calls.

- In `symbols.contains(decl.key)`, the field access is a later argument that the planner treats as potentially effectful.
- In `emit(tree.nodes, symbols, ~code, at: decl.root)`, the separate code buffer is mutable and the last argument is another field access.

The [snapshot helper](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/wasm/records-snapshots.ts) marks the dictionary as shared. The following `symbols.set` then [allocates and copies its backing columns](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/wasm/tables-storage.ts). No old symbol table is needed. A full copy per insertion accounts for the exact `n × (n − 1) / 2` entry count.

| Bindings | Full copies | Entries copied | Table allocation bytes |
| ---: | ---: | ---: | ---: |
| 1,024 | 1,024 | 523,776 | 20,972,000 |
| 2,048 | 2,048 | 2,096,128 | 83,886,560 |
| 4,096 | 4,096 | 8,386,560 | 335,544,800 |

These are [instrumented table counters](../../../docs/architecture/runtime-values.md#storage-counters) from the first seed in a separate optimized SDK build. Bytes count cumulative backing storage with eight-byte references. They exclude object headers, all other data structures and GC overhead. They cannot be used as a peak memory measurement.

### Controlled changes

The [profiling build](../selfhost/build.mjs) makes two changes for the `table` variant. It reads `decl.key` into a local before checking for a duplicate and passes an exclusive loan of the dictionary through recursive emission. The emitter still only reads the dictionary. **Either change alone still produced 4,096 full copies.** Together they produced zero, with 6,138 entries copied during ten growths and 327,520 bytes of cumulative table storage.

The `combined` variant also reads `inst.arg` into a local before indexing the VM's locals array. In the release Wasm, the original `locals[inst.arg]` calls `$copy` on the array. The [next append](https://github.com/voyd-lang/voyd/blob/ff80f8c4c397a4b9a074528d78130c3bdcb3dedf/packages/compiler/src/codegen/wasm/collections-storage.ts) repacks shared storage. Staging the index removes that snapshot from the emitted code. The table counters above do not count array copies.

| Voyd target | Baseline ms | Table ms | Combined ms | Combined speedup | Combined time relative to JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| V8 | 22.422 | 7.732 | 6.156 | 3.64× | 4.74× |
| Wasmtime JIT | 93.057 | 37.093 | 34.441 | 2.70× | 26.54× |
| Wasmtime native AOT | 93.110 | 36.836 | 34.413 | 2.71× | 26.52× |

These are source experiments on the largest case. The compiler and runtime are unchanged. Even with both controls, quadrupling the bindings increased time 4.8× on V8 and about 5.7× on Wasmtime. Fixing these two patterns would leave substantial work.

### CPU and collection profiles

Separate three-second V8 CPU profiles requested a 200 µs sampling interval. Each collected about 9,900 samples. The percentages below are exclusive samples attributed to the named functions. Each profile completed a different number of modules, so a larger percentage can still mean less time per module.

| V8 sample share | Baseline | Table | Combined |
| --- | ---: | ---: | ---: |
| `table.writable` | 53.95% | 0.48% | 0.61% |
| `slots.copy` | 2.79% | 8.37% | 0.84% |
| `copy` and `record.share` | 4.03% | 11.13% | 14.11% |
| Garbage collector | 15.04% | 19.48% | 17.34% |

On Wasmtime, [the trace probe](../selfhost/gc.rs) times the copying collector from processing roots through completion. It excludes initial stack root discovery. These are averages across 32 separate traced invocations per variant and mode. Trace overhead is included here and excluded from the main timings.

| Variant | Collections per module in both modes | JIT collection ms | AOT collection ms | AOT share of traced time |
| --- | ---: | ---: | ---: | ---: |
| Baseline | 88 | 53.36 | 52.38 | 55.2% |
| Table | 24 | 13.79 | 13.80 | 35.7% |
| Combined | 16 | 12.44 | 12.37 | 34.3% |

The falling collection count and collector time support allocation pressure as a major contributor. The combined AOT trace still spent about 23.7 ms per module outside the measured collector interval. The data cannot attribute that remainder to a specific Wasmtime optimization or generated operation.

## Implications for self-hosting

1. Prioritize [V-511](https://linear.app/voyd-lang/issue/V-511/avoid-quadratic-dict-copies-during-name-resolution-with-non-aliasing). Let the argument planner recognize effect-free field reads and prove that independent locals cannot alias a mutable argument. Keep snapshots where callbacks, handlers, defaults or overlapping storage can actually change an earlier value. Count array repacks alongside dictionary copies to catch the same pattern in the VM.
2. Recheck the three sizes and investigate the remaining Wasmtime costs in [V-512](https://linear.app/voyd-lang/issue/V-512/investigate-wasmtime-gc-and-allocation-costs-on-the-self-hosting). Measure token and AST allocation and compare heap sizing policies with peak memory and collection time. The combined control still spends over a third of traced time in collection.
3. Extend the workload with nested scopes, longer-lived trees and realistic error paths as the compiler grows.

## Reproduction

```sh
node apps/benchmarks/selfhost/run.mjs --quick --profile
node apps/benchmarks/selfhost/run.mjs --profile --rounds 4 --out apps/benchmarks/out/selfhost/study
```

See the [runner instructions](../README.md#self-hosting), [process samples](selfhost-samples.csv) and [environment, input hashes, medians, counters and profiles](selfhost-results.json). The command also saves raw V8 `.cpuprofile` files locally.

The run used a working tree based on `df500055` with uncommitted changes on December 24, 2026 (Pacific time). Hardware and tools were Apple M5 Ultra, arm64 Darwin 27.3.0, Node 26.15.1 with V8 14.6.202.34-node.59, Rust 1.99.1 and Wasmtime 51.0.0. Each Voyd variant was compiled once with the local SDK and `optimize: true` for timing. V8 and both Wasmtime modes used those same bytes. Wasmtime JIT compiles embedded Wasm at launch. The native AOT build uses [voyd-image](../../../native/crates/image/build.rs) to precompile with the same Cranelift engine during the Cargo release build. Both use the default copying collector.

Each case runs on one application thread, one target at a time, in a fresh process per round. Target order reverses on even rounds. Each process receives two source strings up front and alternates them during 24 warmups and 32 measurements after the preflights. Each row in the CSV contains those individual times, the first full preflight and the setup time where applicable. The first full preflight runs before any other workload call. Each reported warm time is the median of four process medians.

The clock includes one invocation and fresh compiler and VM data, through return of the scalar digest. Source generation, file I/O, building the compilers, engine setup, transfer of source text and verification are outside the interval. Node uses a direct Wasm export. The [native driver](../selfhost/host.rs) uses the production runtime for the two scalar arguments and the result. Rust runs directly in the same harness without instantiating Wasm. The hosts can have different crossing costs, allocation strategies, GC schedules and JIT behavior. The results describe this machine and workload.
