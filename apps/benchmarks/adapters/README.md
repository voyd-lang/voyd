# Portable adapter measurements

Run on a quiet machine with Node 26, built workspaces, Python 3, Rust 1.99.1 and the wasm32-unknown-unknown target. From the repository root, run these sequentially.

```sh
node apps/benchmarks/adapters/build.mjs
python3 apps/benchmarks/adapters/run.py > observations.csv
python3 apps/benchmarks/adapters/run.py --match apps/benchmarks/results/adapters/json.csv > matched.csv
python3 apps/benchmarks/adapters/run.py --startup > startup.csv
python3 apps/benchmarks/adapters/run.py --sizes > sizes.csv
node apps/benchmarks/adapters/allocations.mjs > allocations.csv
```

The build uses the CLI's self-hosted compiler by default. To compare application compilers with identical providers, build first with `VOYD_BENCH_COMPILER=voyd` for the verified bootstrap seed. Save the calibrated observations, rebuild with `VOYD_BENCH_COMPILER=voyd-selfhost`, then use `--match` with the first CSV. Each build replaces the application and both native images.

Use `--quick` on the Python command for a smoke run. Full runs launch each combination of host and case in a fresh process six times, reversing the order each round. Calibration targets 350 ms per batch to resolve differences with the guest's millisecond clock. Warmup uses 25% of the timed iterations. A single optimized Voyd application prepares inputs, calls the selected provider in a loop, checks results and reports elapsed milliseconds. The cold case measures process wall time for a single scalar call. Native processes are standalone images. Node runs the built CLI with a precompiled application. CPU and peak RSS include startup, warmup and shutdown. The Python driver collects child usage with wait4.

Use `--match` for equal-work CPU and memory comparisons. Very short matched loops can round to 0 ms. Use the calibrated run for throughput. Select a subset with `--cases rows32 markdown`. The `--startup` comparison alternates identical Node applications with and without declared prebuilt bindings for the values provider. Markdown uses its published bindings in both runs. The `--sizes` command reports uncompressed file lengths.

The separate allocation probe counts calls and requested bytes including reallocations in the Rust providers, excluding warmup. It exercises the same operations through the JavaScript host. These counters cover neither host heaps nor Voyd GC. Instrumentation stays out of timed binaries.

Run `python3 apps/benchmarks/adapters/report.py` to check the committed data and reproduce the medians in the [Bunny report](../results/adapter-performance.md). Pass a different results directory as the first argument to compare a fresh set of six-round runs. The original transport and baseline driver are preserved in commit `936f5b74`.
