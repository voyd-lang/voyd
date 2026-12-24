# Portable package adapters on Bunny

24 December 2026 · Apple M5 Ultra, 36 logical CPUs, 256 GiB · macOS 27.3 arm64 · Node 26.15.1, V8 14.6.202.34-node.59 · Wasmtime 51.0.0 · Rust 1.99.1 · Jco transpiler 0.26.0

**The Markdown package now ships its component and prebuilt Jco bindings together.** Rendering a document ran 2.24× faster on Node and 1.47× faster on Wasmtime AOT than with the old JSON transport. A 64 KiB buffer round trip improved 45× and 318× respectively, primarily from the new WasmGC bulk transfer. Native images use only the component. [Authoring and migration](../architecture/external-package-adapters.md) covers the package layout, runtime selection and trust model.

## What changed

1. **JSON** is the original portable core-module transport measured before implementation at `936f5b74`. It used UTF-8 requests and replies with tagged scalars and decimal byte arrays.
2. **Component** is the initial typed transport at `92548ea3`. It uses the same application bytes, iteration counts and Rust provider logic. The change includes the provider bindings and host dispatch needed for the canonical ABI. This comparison isolates that group of changes from later compiler optimizations.
3. **Final** uses the prebuilt package path at `5b6f544b`. It adds bulk WasmGC byte transfers, cached conversion plans, record projections, direct Jco values and a typed Wasmtime byte-buffer call. The application source is identical in all runs. Its optimized Wasm grew by 137 bytes.

The application SHA-256 was `8a442335f1aab3f8e25a54bf38b4fff57f6aca64566396b04f7ba4e80129e2b9` for the first two measurements and `e78c9f4addd43c39c5f99aa358dc7ee37f7d4112373be158c9b0fbd0b5caa652` for the final run.

## End-to-end call time

Medians in **µs per completed operation**. Speedup divides JSON time by final time. Throughput is the reciprocal of the final median. The measured loop includes Voyd code, host dispatch, both conversions, the provider and correctness checks. It excludes process startup, preparing inputs and warmup.

| Host | Operation | JSON | Component | Final | Speedup | Final calls/s |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Node | Increment | 1.04 | 0.745 | 0.165 | 6.29× | 6,055,037 |
| Node | Invert 4 KiB | 236.43 | 77.14 | 5.17 | 45.72× | 193,387 |
| Node | Invert 64 KiB | 3,688.89 | 1,200.00 | 81.09 | 45.49× | 12,332 |
| Node | Reverse 32 records | 162.55 | 129.89 | 34.22 | 4.75× | 29,220 |
| Node | Markdown | 76.71 | 69.29 | 34.22 | 2.24× | 29,220 |
| AOT | Increment | 0.341 | 0.277 | 0.275 | 1.24× | 3,642,870 |
| AOT | Invert 4 KiB | 355.00 | 183.00 | 1.45 | 244.92× | 689,920 |
| AOT | Invert 64 KiB | 5,858.33 | 2,916.67 | 18.42 | 318.08× | 54,295 |
| AOT | Reverse 32 records | 119.30 | 86.39 | 55.49 | 2.15× | 18,020 |
| AOT | Markdown | 63.97 | 50.67 | 43.50 | 1.47× | 22,989 |
| JIT | Increment | 0.338 | 0.278 | 0.274 | 1.23× | 3,647,972 |
| JIT | Invert 4 KiB | 356.00 | 184.00 | 1.46 | 243.03× | 682,666 |
| JIT | Invert 64 KiB | 5,866.67 | 2,950.00 | 18.21 | 322.20× | 54,920 |
| JIT | Reverse 32 records | 120.50 | 86.39 | 56.27 | 2.14× | 17,771 |
| JIT | Markdown | 63.97 | 50.85 | 43.66 | 1.47× | 22,905 |

The initial component reduced the cost of the 64 KiB case by about 3× on Node and 2× on native. Most of the remaining improvement required eliminating **per-byte calls across the application boundary**. The application now copies only the visible range into a packed snapshot. Node moves chunks through one private scratch page. Wasmtime uses array slice operations and a typed `Vec<u8>` input and output. These are owned copies. Nested byte fields in a general Wasmtime record still use a list of component values, so a record containing a large buffer may cost substantially more than the buffer-to-buffer case.

Markdown exercises a real parser, string handling and nested variants. Its improvement is smaller because the provider still parses and builds the document. The scalar and record cases run faster on Node here. Native leads for large byte buffers. These are synchronous package calls. The mixed HTTP app uses platform effects and its own JSON handling, so these ratios cannot predict HTTP throughput or latency.

### Record conversion experiment

The following smaller runs used the original call counts and the same inputs. The first column already includes bulk byte transfer and cached conversion plans. The second adds direct field reads, unit and one-field constructors, and key reuse. The third additionally converts WasmGC records directly to Jco arguments and back on Node. The native runs act as controls for the last change. These trials precede the final manifest and use shorter batches, which can affect Node tiering.

| Host | Operation | Before projections, µs | With projections, µs | With direct Jco, µs |
| --- | --- | ---: | ---: | ---: |
| Node | Reverse 32 records | 54.01 | 44.75 | 37.29 |
| Node | Markdown | 40.00 | 37.71 | 35.86 |
| AOT | Reverse 32 records | 86.05 | 55.88 | 55.71 |
| AOT | Markdown | 48.59 | 43.61 | 43.61 |
| JIT | Reverse 32 records | 86.73 | 56.39 | 56.39 |
| JIT | Markdown | 48.86 | 43.70 | 43.79 |

## Whole-process costs at equal work

Each row compares **exactly the same number of calls and warmups** within a host. CPU is process user plus system time, including startup and shutdown. Memory is the median process peak RSS. The Node process includes the CLI and its imports. The native executables include the application and both providers. For fast cases the fixed startup cost can dominate, especially on Node and JIT.

| Host | Workload | Timed calls | JSON CPU ms | Final CPU ms | JSON peak MiB | Final peak MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Node | Increment | 280,000 | 657.74 | 320.48 | 230.54 | 230.70 |
| Node | Invert 4 KiB | 1,400 | 667.66 | 255.59 | 229.52 | 235.78 |
| Node | Invert 64 KiB | 90 | 672.48 | 250.11 | 275.03 | 231.84 |
| Node | Reverse 32 records | 1,944 | 708.91 | 374.76 | 230.02 | 231.90 |
| Node | Markdown | 3,500 | 685.05 | 475.93 | 232.89 | 236.65 |
| AOT | Increment | 1,000,000 | 428.68 | 344.79 | 11.65 | 10.04 |
| AOT | Invert 4 KiB | 1,000 | 446.73 | 4.99 | 12.83 | 10.13 |
| AOT | Invert 64 KiB | 60 | 443.41 | 5.16 | 311.92 | 11.08 |
| AOT | Reverse 32 records | 2,917 | 438.87 | 208.87 | 12.29 | 10.33 |
| AOT | Markdown | 5,526 | 446.71 | 303.46 | 12.07 | 10.52 |
| JIT | Increment | 1,000,000 | 704.40 | 530.10 | 40.41 | 38.25 |
| JIT | Invert 4 KiB | 1,000 | 727.90 | 189.29 | 41.09 | 38.27 |
| JIT | Invert 64 KiB | 60 | 723.71 | 189.67 | 339.73 | 39.19 |
| JIT | Reverse 32 records | 2,917 | 722.10 | 393.56 | 40.70 | 38.29 |
| JIT | Markdown | 5,526 | 726.78 | 490.99 | 40.52 | 38.48 |

The largest change was the native 64 KiB case. AOT peak RSS fell from 311.9 to 11.1 MiB. The initial component already reached 10.7 MiB on the unchanged application. On Node several small cases used slightly more memory after migration. The peak is a high-water mark for the entire process. It cannot identify how much of that memory belonged to WasmGC, JavaScript or the provider.

## Startup and package size

Each cold run starts a process with both providers selected and a precompiled application, executes one increment, checks its answer and exits. The OS file cache was left alone. The numbers reflect new processes with potentially warm files. Wasmtime JIT still compiles on startup. AOT uses locally precompiled application and provider images.

| Host | JSON wall ms | Final wall ms | JSON peak MiB | Final peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Node | 194.15 | 197.89 | 217.46 | 217.72 |
| AOT | 4.84 | 4.51 | 11.69 | 9.96 |
| JIT | 284.95 | 189.96 | 40.41 | 38.13 |

The first launch of the freshly built native files was slower than subsequent starts. AOT took 185.40 ms on that launch and 4.15–5.19 ms on the other five. JIT took 414.36 ms and 189.25–190.63 ms respectively. All observations are included. The original JSON images had already been smoke-tested. This difference includes the effects of launching a newly built file.

In a separate alternating Node run, only the values provider's `bindings` declaration changed. Both versions use the same application, component files and prebuilt Markdown. Shipping both bindings took **195.56 ms** wall, 232.92 ms CPU and 218.40 MiB peak. Generating the values binding locally took **317.15 ms** wall, 563.92 ms CPU and 291.32 MiB peak. Prebuilding saved 122 ms of process wall time here. The digest detects a stale pair. A published JavaScript file still needs to be trusted. Without a declaration Node generates bindings locally and ignores neighboring JS files.

| Uncompressed artifact | JSON bytes | Final bytes | Change |
| --- | ---: | ---: | ---: |
| Application Wasm | 56,500 | 56,637 | +0.24% |
| Values provider with JS | 286,722 | 66,781 | -76.71% |
| Markdown provider with JS | 896,441 | 798,571 | -10.92% |
| Native AOT executable | 7,238,768 | 6,909,872 | -4.54% |
| Native JIT executable | 12,964,416 | 14,900,432 | +14.93% |

The values provider uses 33,712 bytes of Wasm and 33,069 bytes of JS. Markdown uses 767,941 and 30,630 bytes respectively. The JS contains no duplicate core. The JIT image now includes component compilation support. AOT avoids shipping that compiler. These sizes exclude the Node installation and npm dependencies. The Node CLI includes Jco and esbuild for authoring and component-only packages, even when a normal application never loads them.

## Provider allocations

A separate instrumented build runs the same operations through the JavaScript host, warms up 16 calls, resets the counters and measures 100 calls. These are **Rust provider allocator requests per operation**, counting allocations and reallocations. Requested bytes sum the requested sizes, including replacement buffers. They measure neither live memory nor the host, application GC or engine allocations. The timed binaries contain no instrumentation.

| Operation | JSON requests | Final requests | JSON requested bytes | Final requested bytes |
| --- | ---: | ---: | ---: | ---: |
| Increment | 1 | 0 | 96 | 0 |
| Invert 4 KiB | 19 | 1 | 398,140 | 4,096 |
| Invert 64 KiB | 23 | 1 | 6,357,820 | 65,536 |
| Reverse 32 records | 586 | 35 | 60,016 | 3,312 |
| Markdown | 359 | 277 | 70,612 | 64,106 |

## Method and reproduction

- [The Voyd program](../../apps/benchmarks/adapters/main.voyd) checks a chained increment, inverts cyclic bytes and checks length and a rotating position, reverses records with Unicode strings, optional costs, flags and IDs above 2⁵³, and validates the length and heading of a 15-node Markdown result. The [provider](../../apps/benchmarks/adapters/provider/provider.rs) applies the operations in Rust. Markdown uses the shipped renderer.
- Build with `-o` and Cargo release profiles. Run the built Node CLI with `--run-wasm` and native executables with the same time and adapter grants. Each matrix contains six rounds of 18 fresh processes. Run one job at a time, reversing order each round. Versions ran at successive checkpoints, so machine conditions could vary between commits.
- Warm up with one quarter of the measured count rounded down. Use the guest monotonic millisecond clock for timed loops. Calibrate near 350 ms per batch, then hold each count fixed for all six rounds. The initial component replay and equal-work CPU and RSS runs reuse JSON counts. Do not compute speedups from the final short matched batches, which can be close to the 1 ms clock resolution.
- The final calibrated batches lasted 296–362 ms. The largest within-cell spread (maximum minus minimum divided by median) was 11.5% for the JIT 64 KiB buffer case. These are single-machine medians from six runs per cell. Differences of a few percent warrant a repeat on the deployment machine.
- Follow the [benchmark instructions](../../apps/benchmarks/adapters/README.md). To reproduce the baseline use a separate checkout of `936f5b74` with its lockfiles. To regenerate all summary statistics from the committed data, run `python3 apps/benchmarks/adapters/report.py`. It checks round order, counts, warmup and matched work before computing medians.

### Raw observations

- [Original JSON](adapters/json.csv), [initial component with identical app](adapters/component-only.csv), [final equal work](adapters/component-matched.csv), [final calibrated](adapters/components.csv) and [prebuilt versus generated startup](adapters/startup.csv)
- [Before record projections](adapters/before-projections.csv), [with projections](adapters/record-projections.csv) and [direct Jco conversion](adapters/direct-jco.csv)
- [JSON allocations](adapters/json-allocations.csv), [component allocations](adapters/component-allocations.csv), [JSON sizes](adapters/json-sizes.csv) and [component sizes](adapters/component-sizes.csv)
