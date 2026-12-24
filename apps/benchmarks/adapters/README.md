# Portable adapter measurements

Run on a quiet machine with Node 26, built workspaces, Python 3, Rust 1.99.1 and the wasm32-unknown-unknown target. From the repository root, run these sequentially.

```sh
node apps/benchmarks/adapters/build.mjs
python3 apps/benchmarks/adapters/run.py > observations.csv
node apps/benchmarks/adapters/allocations.mjs > allocations.csv
```

Use `--quick` on the Python command for a smoke run. Full runs launch each combination of host and case in a fresh process six times, reversing the order each round. Calibration targets 350 ms per batch to resolve differences with the guest's millisecond clock. Warmup uses 25% of the timed iterations. A single optimized Voyd application prepares inputs, calls the selected provider in a loop, checks results and reports elapsed milliseconds. The cold case measures process wall time for a single scalar call. Native processes are standalone images. Node runs the built CLI with a precompiled application. CPU and peak RSS include startup, warmup and shutdown. The Python driver collects child usage with wait4.

The separate allocation probe counts calls and requested bytes including reallocations in the Rust providers, excluding warmup. It exercises the same operations through the JavaScript host. These counters cover neither host heaps nor Voyd GC. Instrumentation stays out of timed binaries.
