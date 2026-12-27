# Repeating the comparisons

Use an isolated checkout of `a08803db` for the historical runs. Its SDK and phase probes still include the TypeScript compiler. The current scripts compare two Voyd builds.

Use the repository root and the [benchmark toolchains](../../README.md#run), including the [native prerequisites](../../../../native/README.md). The adapter run also requires Python 3 and Rust's `wasm32-unknown-unknown` target. Use a quiet machine with loopback networking. Run the groups serially. These commands use a fresh output directory and snapshot names. Pick a new prefix for each repeat.

## Compiler and SDK

```sh
set -e
p=apps/benchmarks/out/incremental
prefix=inc3
mkdir -p "$p"
npm ci
npm run build
npm run bootstrap:selfhost
cmp build/selfhost/stage3.wasm packages/sdk/dist/selfhost/compiler.wasm
node scripts/selfhost/benchmark.mjs --wasmtime --out "$p/parity"
npm run bench:incremental -- --out "$p"
node scripts/selfhost/phases.mjs --profile --out "$p"
node scripts/selfhost/phases.mjs --out "$p"
node scripts/selfhost/allocations.mjs > "$p/allocations.json"
node --conditions=voyd-source --import tsx tests/performance/scripts/language-server.mjs > "$p/editor.json"
VOYD_STORAGE_REPORT="$PWD/$p/seed-storage.json" npm run test:perf
VOYD_STORAGE_REPORT="$PWD/$p/voyd-storage.json" VOYD_SELFHOST_COMPILER="$PWD/build/selfhost/stage3.wasm" npm run test:perf
for level in voyd release; do
  for cache in none memory; do
    node scripts/selfhost/profile.mjs \
      --level "$level" --cache "$cache" --out "$p/profiles"
  done
done
```

The timing runners check hashes and compiler output, with counters and profiles collected independently. Run the [phase comparison](../../../../scripts/selfhost/phases.mjs) in its own Node process. Its [probes](../../../../scripts/selfhost/phase-probes.mjs) expect the JavaScript produced by the root build.

## Isolating syntax reuse

The [parser comparison](parse-control.json) changes one decision at a time in temporary copies of [module_syntax.voyd](../../../../packages/compiler/selfhost/src/module_syntax.voyd). It rebuilds the control compilers from the same stage 3 and keeps the SDK session and runtime constant. The unmodified compiler must reproduce its own bytes. All three compilers must produce the same bytes for each edit. Each version of an edited program must produce a different result hash.

<details>
<summary>Repeat the control at this revision</summary>

This command reuses the input generator and order rotation from the measured [SDK runner](../../../../scripts/selfhost/incremental.mjs). The probes and edits depend on the source layout at this revision.

```sh
(
  cat <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { compile, compilerSources } from "./scripts/selfhost/driver.mjs";
import { compilerVersions } from "./scripts/selfhost/compiler-edit.mjs";
import { fingerprint } from "./scripts/selfhost/inputs.mjs";
import { editorProject } from "./tests/performance/scripts/editor-project.mjs";
import { revision } from "./apps/benchmarks/runner/build.mjs";
import { median } from "./apps/benchmarks/runner/stats.mjs";

const request = compilerSources();
const compiler = readFileSync("build/selfhost/stage3.wasm");
const runtime = readFileSync("build/selfhost/runtime.wasm");
const report = {
  revision: revision(), compiler: fingerprint(compiler), runtime: fingerprint(runtime),
  source: fingerprint(JSON.stringify(request)), node: process.version, v8: process.versions.v8,
  level:"voyd", compilerCache:"memory", variants: {}, measurements: []
};
const sdks = {};
for (const name of ["fresh", "modules", "incremental"]) {
  const project = structuredClone(request);
  const file = project.files.find(f => f.file === "/src/module_syntax.voyd");
  const previous = file.source;
  if (name === "fresh")
    file.source = file.source.replace("if value.root == root and previous.input.file == input.file:", "if false:");
  if (name === "modules")
    file.source = file.source.replace("reparse(input, previous, module: module)", "parse(input, module: module)");
  assert.equal(previous === file.source, name === "incremental");
  const build = await compile({compiler, runtime, request: project});
  assert(build.success, JSON.stringify(build.diagnostics).slice(0,200));
  const digest = fingerprint(build.wasm);
  assert.equal(digest === report.compiler, name === "incremental");
  report.variants[name] = digest;
  sdks[name] = new WebAssembly.Module(build.wasm);
}
const names = Object.keys(sdks);
assert.equal(new Set(Object.values(report.variants)).size, names.length);
for (const project of ["tiny","workspace","declarations","shifted","compiler"]) {
  const runs = [], hashes = [];
  const versions = inputs(project);
  for (const key of names) {
    const sdk = createSelfHostedCompiler({compiler: sdks[key], runtime, compilerCache:"memory"});
    runs.push({key, sdk, warmup:[], samples:[]});
  }
  const samples = process.env.QUICK ? 2 : project === "compiler" ? 18 : project === "tiny" ? 120 : 36;
  const warmup = process.env.QUICK ? 2 : project === "compiler" ? 6 : project === "tiny" ? 36 : 12;
  for (let n = 0; n < warmup + samples; n++) {
    for (const row of order(runs, n)) {
      const version = n % 2;
      const options = {...versions[version], optimizationLevel: "voyd"};
      const start = performance.now();
      const output = await row.sdk.compile(options);
      const elapsed = performance.now() - start;
      assert(output.success, JSON.stringify(output.diagnostics).slice(0,200));
      const hash = fingerprint(output.wasm);
      hashes[version] ??= hash;
      assert.equal(hash, hashes[version]);
      (n < warmup ? row.warmup : row.samples).push(elapsed);
    }
  }
  assert.notEqual(hashes[0], hashes[1]);
  if (project === "compiler") assert.equal(hashes[0], report.compiler);
  for (const {key,sdk,warmup,samples} of runs) {
    const stats = await sdk.parseCacheStats();
    assert.equal(stats.reused === 0, key === "fresh");
    if (key !== "incremental") assert.equal(stats.reusedDeclarations, 0);
    report.measurements.push({key, project, hashes, stats, warmup, samples, medianMs: median(samples)});
  }
}
console.log(JSON.stringify(report,null,2));
JS
  sed -n '/^function inputs(project) {/,/^}/p; /^function order(rows, round) {/,/^}/p' scripts/selfhost/incremental.mjs
) | node --input-type=module > "$p/parse-control.json"
```

</details>

## Checking the rewrite baseline

We compiled the same sources with an archive of `drewy/voyd-rewrite` at `a98bbce1`. We checked module loading against the archive to keep the archived compiler, SDK, JS host and library together. To compare the [six release hashes](rewrite.json), prepare a separate checkout of that revision with `npm ci` and `npm run bundle:sources`. From the current checkout, set `old` to its absolute path. Run this in the same location used for the current build because source paths affect Wasm bytes.

```sh
old="$(realpath ../voyd-rewrite)"
TSX_TSCONFIG_PATH="$old/tsconfig.dev.json" node --conditions=voyd-source --import tsx --input-type=module <<'JS'
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { createSdk } from "@voyd-lang/sdk"
import { compilerSources } from "./scripts/selfhost/driver.mjs"
import { fingerprint } from "./scripts/selfhost/inputs.mjs"
const base = resolve(process.env.TSX_TSCONFIG_PATH, "../packages")
for (const name of ["sdk", "compiler", "lib", "js-host"]) {
  assert(fileURLToPath(import.meta.resolve("@voyd-lang/" + name)).startsWith(base + "/"))
}
const sdk = createSdk({ compilerCache: "none" })
const request = compilerSources()
const read = file => readFileSync(file, "utf8")
const expected = JSON.parse(read("apps/benchmarks/results/selfhost-incremental/rewrite.json"))
assert.equal(fingerprint(JSON.stringify(request)), expected.source)
const example = (name, virtual = false) => {
  const file = resolve("apps/benchmarks", name)
  return { entryPath: virtual ? "/src/main.voyd" : file, source: read(file) }
}
const inputs = {
  Rebuild: { entryPath: request.entry, files: Object.fromEntries(request.files.map(f => [f.file, f.source])) },
  Bytecode: example("selfhost/compiler.voyd", true),
  Ray: example("voyd/ray.voyd", true),
  "app/quotes": example("voyd/server.voyd"),
  "app/server": example("voyd/requests.voyd"),
  "app/bytecode": example("selfhost/compiler.voyd")
}
for (const { workload, seed } of expected.items) {
  const output = await sdk.compile({ ...inputs[workload], optimizationLevel: "release" })
  assert(output.success, JSON.stringify(output.diagnostics))
  assert.equal(fingerprint(output.wasm), seed, workload)
}
JS
```

## Matched allocation control

From a separate checkout at `9ad0f9f3`, save the complete earlier compiler request along with that revision's own compiler and runtime.

```sh
npm ci
npm run build
npm run bootstrap:selfhost
node --input-type=module -e 'import { compilerSources } from "./scripts/selfhost/driver.mjs"; process.stdout.write(JSON.stringify(compilerSources()))' > build/selfhost/request.json
```

From the current checkout, point `old` at the earlier checkout's `build/selfhost` directory. Use the same request for both commands.

```sh
old=../voyd-9ad0f9f3/build/selfhost
node scripts/selfhost/allocations.mjs --stage "$old" --request "$old/request.json" > "$p/allocations-before.json"
node scripts/selfhost/allocations.mjs --request "$old/request.json" > "$p/allocations-after.json"
```

The [allocation probe](../../../../scripts/selfhost/allocations.mjs) adds 64-bit counters at the [instruction boundaries](../../../../native/crates/abi/examples/allocation_sites.rs) in a disposable module. Each run checks output bytes against an unmodified invocation. For the [matched timing control](matched.json), create both compilers with `createSelfHostedCompiler` and `compilerCache: "none"`. Pass each its own `stage3.wasm` and `runtime.wasm`. Turn the same earlier request into SDK inputs by mapping the file names to their source strings and selecting `optimizationLevel: "voyd"`. For the closed call, use the [driver](../../../../scripts/selfhost/driver.mjs) with that request. Rotate the four combinations every two rounds and reverse the second round in each pair. Keep the 16 rounds after the first four. Validate every output against its compiler's output hash from the allocation probe. The separate historical memory and inlining experiments are described in the [report](../selfhost-incremental.md).

## Bytecode workload

Each snapshot uses its own local SDK and compiler. Keep the source identical across the four builds. `seed` and `release` use Binaryen release optimizations. `seed-voyd` and `voyd` use language optimizations. The latter pair retains the seed's normal assembly and cleanup step.

```sh
for mode in seed release seed-voyd voyd; do
  node apps/benchmarks/selfhost/stages.mjs save "$prefix-$mode" "$mode"
done
stages="$prefix-seed,$prefix-release,$prefix-seed-voyd,$prefix-voyd"
node apps/benchmarks/selfhost/run.mjs --compare "$stages" --rounds 4 --java \
  --all-sizes --steady --profile --out "$p/engines"
for stage in compile lex parse; do
  node apps/benchmarks/selfhost/run.mjs --compare "$stages" --rounds 4 --java \
    --all-sizes --steady --through "$stage" --out "$p/engines-$stage"
done
```

## Applications and size

The historical target `voyd` uses the TypeScript seed. The `-selfhost` suffix selects the Voyd compiler. Both emit release Wasm for the timed workloads.

```sh
runner=apps/benchmarks/runner/main.mjs
languages=voyd,voyd-selfhost,javascript,rust,swift,java,go
reverse=go,java,swift,rust,javascript,voyd-selfhost,voyd
native=native,native-selfhost,native-jit,native-jit-selfhost
node "$runner" --workload server --languages \
  "voyd,voyd-selfhost,$native,javascript,rust,swift,java,go" --out "$p/quotes"
node "$runner" --workload server --languages \
  go,java,swift,rust,javascript,native-jit-selfhost,native-jit,native-selfhost,native,voyd-selfhost,voyd --out "$p/quotes-reverse"
node "$runner" --workload ray --languages "$languages" --out "$p/ray"
node "$runner" --workload ray --languages "$reverse" --out "$p/ray-reverse"
node "$runner" --workload ray --steady --languages "$languages" --out "$p/ray-steady"
node "$runner" --workload ray --steady --languages "$reverse" --out "$p/ray-steady-reverse"
node "$runner" --workload sizes --languages "$languages" --out "$p/sizes"
```

### Node transport controls

These compare the production SDK with exported scalar functions, then change how the experimental adapter stores products and matches routes. The listener, request checks and response encoding are shared across prototype variants.

```sh
driver=apps/benchmarks/profile/matched.mjs
node "$driver" --parity --rounds 3 --out "$p/specialized"
node "$driver" --rounds 3 --out "$p/specialized"
node "$driver" --routes --rounds 3 --out "$p/specialized"
```

## Engine and collector controls

```sh
engine=apps/benchmarks/wasmtime/run.mjs
for compiler in voyd voyd-selfhost; do
  export VOYD_BENCH_COMPILER=$compiler
  dir="$p/engine-$compiler"
  node "$engine" build --out "$dir"
  node "$engine" verify --out "$dir"
  node "$engine" kernels --rounds 4 --out "$dir"
  node "$engine" ray --rounds 4 --out "$dir"
  node "$engine" memory --out "$dir"
  node "$engine" requests --rounds 4 --seed 73 --out "$dir"
done
unset VOYD_BENCH_COMPILER
```

## HTTP

The route comparison uses the targets built by the server suite. Keep the same build directory between those commands.

```sh
cases=local,effect,file,upstream,json,cart,checkout,mixed,sync
targets="node-wasm,node-wasm-selfhost,$native,rust,rust-poll,javascript,go"
node "$runner" --workload requests --languages voyd,voyd-selfhost,javascript \
  --cases "$cases" --rounds 2 --seed 73 --out "$p/requests"
node apps/benchmarks/native/suite.mjs --targets "$targets,go-2,go-4,go-8,go-16,go-default" \
  --rounds 2 --seed 73 --out "$p/server"
node "$engine" requests --cases "$cases" --targets "$targets" --rounds 2 --seed 73 --out "$p/routes"
node apps/benchmarks/selfhost/requests.mjs --rounds 4 --matrix --out "$p/callbacks"
```

### JSON field order and spacing

Repeat the cases that include JSON request bodies. Use the compact measurements from the route comparison for the reference values.

```sh
for fmt in reordered pretty; do
  node "$runner" --workload requests --languages voyd,voyd-selfhost,javascript \
    --cases json,cart,checkout,mixed --json-format "$fmt" --rounds 2 --seed 73 \
    --out "$p/sdk-$fmt"
  node "$engine" requests --cases json,cart,checkout,mixed --json-format "$fmt" \
    --targets "$targets" --rounds 2 --seed 73 --out "$p/prebuilt-$fmt"
done
```

### Longer runs

We repeated the synchronous, JSON and mixed cases with 120,000 warmups and 15 batches of 24,000 requests in each process. The SDK driver runs both orders per round. The driver for prebuilt programs alternates the order every round.

```sh
node "$runner" --workload requests --steady --languages voyd,voyd-selfhost,javascript \
  --cases sync,json,mixed --rounds 2 --seed 73 --out "$p/sdk-steady"
node "$engine" requests --steady --cases sync,json,mixed --targets "$targets" \
  --rounds 4 --seed 73 --out "$p/prebuilt-steady"
```

### Native heap control

Run this shorter version of the route experiment in separate builds of `a08803db` and `3003eaea`. The `native` action prepares the native executables before the first request. Compare the `requestsPerSecond` and `audit.metrics.heapCapacity` fields in `native.json` with the memory lookup rows in [heap-routes.csv](heap-routes.csv).

```sh
node apps/benchmarks/wasmtime/run.mjs native --cases effect \
  --targets native,native-selfhost,native-jit,native-jit-selfhost \
  --rounds 2 --seed 73 --out "$p/heap-control"
```

The [capacity sweep](heap-experiment.csv) used an additional local profiling build. To repeat the instrumentation, use the [native benchmark server](../../native/src/main.rs) with the `compiler` feature and default features disabled. Replace the call to `voyd_image::program()?` in that profiling build with a load of the same Wasm via the public embedding API. The equivalent Rust expression for the program is

```rust
voyd_image::host::Program::compile_with_initial_heap(
    &std::fs::read(path)?,
    voyd_image::host::Collection::Copying,
    kib * 1024,
)?
```

Use `apps/benchmarks/build/native/requests.wasm` and its `selfhost/requests.wasm` sibling. On the earlier host, try 0 (the engine default), 128, 256, 512 and 1,024 KiB with TypeScript then Voyd at each size. Reverse the full list in round two. On the later host, use 0 and 1,024 KiB and add a third round in forward order. Reuse the [server driver](../../runner/server.mjs) with `fullServerProfile`, eight connections, the `effect` case, seed 73, compact JSON and zero upstream delay.

For the separate collection measurement, link the [collector trace](../../selfhost/gc.rs) and the existing `log` dev dependency in a profiling example. Start tracing at the first audit signal, after warmup. On the second signal, call `gc::finish` with the elapsed time, request count and current heap capacity. Record its counters alongside the normal audit. Use one process per combination with 12,000 warmups and two 12,000-request batches. Keep trace logging off in the timing processes.

## Portable adapters

```sh
mkdir -p "$p/adapters"
for compiler in voyd voyd-selfhost; do
  VOYD_BENCH_COMPILER="$compiler" node apps/benchmarks/adapters/build.mjs
  d="$p/adapters/$compiler"
  shasum -a 256 apps/benchmarks/build/adapters/app.wasm apps/benchmarks/build/adapters/node_modules/values/values.wasm > "$d.sha256"
  python3 apps/benchmarks/adapters/run.py --sizes > "$d-sizes.csv"
  python3 apps/benchmarks/adapters/run.py --startup > "$d-startup.csv"
  if [ "$compiler" = voyd ]; then
    python3 apps/benchmarks/adapters/run.py > "$d.csv"
  else
    python3 apps/benchmarks/adapters/run.py --match "$p/adapters/voyd.csv" > "$d.csv"
  fi
done
node apps/benchmarks/adapters/allocations.mjs > "$p/adapters/allocations.csv"
```
