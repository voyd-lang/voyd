# Distribution and reproducible measurements

Use the same compiler and library inputs for installed applications and development. Keep external toolchains in explicit verification lanes.

## Package resolution

- Use Node 26 and the existing npm/Turbo workspaces. All development imports use an explicit `voyd-source` condition or local TS path mappings so Vite development builds can consume installed packages. Browser checks use the installed Chrome with a fresh profile. The standard library, VX and web sources are bundled deterministically at build time for in-memory compilation.
- Build the global CLI from the locked workspace dependency graph. Pack runtime dependencies alongside the command so it works outside the repository, even if a different compiler with the same version is published. Keep Node selection in the installer. Only the optional POSIX pinned install rewrites the staged launchers.

## Application benchmarks

- Measure the [server and renderer](../../../apps/benchmarks/README.md) independently. A server result includes HTTP, decoding and serialization in the language's normal host. The renderer is self-contained. Compare identical raw RGB bytes before accepting timings. Keep external toolchains out of the default test lane.

Keep the six-language GET and renderer workloads as historical controls. Exercise effectful handlers, file and HTTP reads, and typed JSON separately against idiomatic Node. Give both implementations the same account adapter and audit completed reads alongside response checks. Use independent server processes for timing and profiling so instrumentation does not affect the throughput comparison.

Build one executable per workload and verify both distribution and development artifacts. Account for the JS host separately from the complete Wasm file. Keep the original renderer protocol and also report longer runs because Java changed speed late enough to affect its rank. See the [measurements, limits and reproduction commands](../../../apps/benchmarks/results/request-performance.md).

## Comparing engines

- Keep engine testing separate from shipping a general-purpose native web host. Compile ordinary Voyd once, discover the fixture's static registration and shape plans at build time, and generate a small companion Wasm module. Instantiate both modules in the same store. Check site and target identities during native registration and use captures from that instance. No Node process is needed to run the native server itself.
- Keep guest references in Wasm. A bounded table owns suspended tokens. The host passes slot numbers and scalar arguments, releases the store before awaiting I/O and cancels abandoned continuations. The optional UTF-8 path borrows linear scratch only until the next return to the host. Materialize values needed by a suspended handler in WasmGC storage.
- Preserve the normal ABI and compiler defaults while varying codecs and collectors. The experimental generator supports the fixture's required integer records and one array of records. A miss precedes application dispatch so a host parse cannot repeat a user effect. Keep both the packed and row-by-row controls to separate parsing from transfer.
- Only deserialize Wasmtime machine code produced by the current process and engine. Keep the native artifact size and the standalone Wasm payload separate. The [Bunny report](../../../apps/benchmarks/results/wasmtime-performance.md) records tradeoffs and scope.
- Measure the production runtime using a small embedding with three account grants. Separate JIT and AOT, count peak RSS across the entire server process and compare with a Node process loading the same precompiled artifact. [Bunny results](../../../apps/benchmarks/results/native-performance.md) include a Rust connection-scheduling control, since the host can dominate differences between guest implementations.
- Compare Go and Voyd first with one scheduler slot, and also measure Go's default and intermediate scheduler sizes. Keep the same seven routes, positional file reads, pooled HTTP and verified lookup counts. Export CSV by column name so implementations can emit counters in any order. [The full report](../../../apps/benchmarks/results/go-performance.md) separates the main comparison from the scheduler follow-up.
- Compare an unchanged application first, then time the new projections and bulk copies separately. The [Bunny report](../../../apps/benchmarks/results/adapter-performance.md) includes equal-work CPU and memory, calibrated throughput and the size cost of retaining a component compiler in the JIT image.
