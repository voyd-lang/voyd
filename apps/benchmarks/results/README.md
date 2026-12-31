# Benchmark results

These reports record measurements on the named machine and revisions. Each report describes its workload, controls and limitations. Use the [benchmark runner](../README.md) to collect a new sample. Keep the original CSVs alongside the reports that interpret them.

| Question | Reports |
| --- | --- |
| How did the compiler migration affect SDK clients and generated code? | [Compiler cutover](compiler-cutover/README.md) |
| What do nominal IDs and union tags cost in arrays? | [Compact values on both engines](representations/README.md) |
| What does interning save in the type checker? | [Lookup, substitution and specialization](identities/README.md) |
| Did the compiler or its generated programs regress? | [Pinned workload and regression policy](selfhost-regression/README.md) |
| How much memory do full SDK builds and long edit sessions use? | [Peak memory, latency and retained heap](compiler-memory/README.md) |
| What does synchronous or suspended cleanup cost? | [Cleanup measurements](cleanup/README.md) |
| How much of a checked program survives an edit? | [Check-only and executable builds](semantic-edits/README.md) |
| How quickly can each SDK rebuild after edits, and how fast is the resulting code? | [Incremental compilation and full application comparisons](selfhost-incremental.md), [earlier runtime port](selfhost-runtime.md) |
| How closely does optimized self-hosted output match the TypeScript seed? | [Compiler optimization parity](selfhost-parity.md) |
| How does Voyd perform as a compiler implementation language? | [Self-hosting workload and profiles](selfhost-performance.md), [seven compiler changes](selfhost-optimizations.md) |
| How did the five experiments affect runtime and optimized compile time? | [Compiler and HTTP measurements](compiler-and-http.md), [mixed HTTP follow-up](mixed-followup.md) |
| Why did we remove four-row writes? | [HTTP batching comparison](batching.md) |
| How did the HTTP prototype inform the release optimizer? | [Server investigation](server-performance.md), [release optimization](release-performance.md) |
| How do asynchronous requests, rendering and artifact sizes compare? | [Application workloads](request-performance.md), [mixed HTTP](mixed-performance.md) |
| How much does the engine or host change the result? | [Wasmtime and V8](wasmtime-performance.md), [native host](native-performance.md), [Go comparison](go-performance.md) |
| What does crossing a package boundary cost? | [Portable components and prebuilt bindings](adapter-performance.md) |

For historical TypeScript comparisons, run the commands with the scripts and
lockfile from the report’s revision. Use `ff80f8c4` for the earlier optimizer
experiments, `d96a14db` for parity, `9ad0f9f3` for the runtime, and
`a08803db` for incremental compilation. The last SDK with the TypeScript
compiler as its default is `e5bca588`. The current regression check keeps
the [original revision and thresholds](selfhost-regression/README.md)
with a verified update to conditional syntax.

Run `python3 apps/benchmarks/adapters/report.py` from the repository root to validate the [adapter samples](adapters) and reproduce their summary. See the [adapter workload](../adapters/README.md) to repeat the measurements.
