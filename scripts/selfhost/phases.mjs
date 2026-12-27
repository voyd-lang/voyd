import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { median } from "../../apps/benchmarks/runner/stats.mjs";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import { readSeed, pinned } from "./seed.mjs";
import { createSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { parseArgs } from "node:util";

// Measure the two bootstrap paths without Binaryen or cache hits.
const {
  values: { profile, quick, out },
} = parseArgs({
  options: {
    profile: { type: "boolean", default: false },
    quick: { type: "boolean", default: false },
    out: { type: "string", default: "apps/benchmarks/out/selfhost-parity" },
  },
});
mkdirSync(out, { recursive: true });
const bytes = readFileSync(join(buildRoot, "stage3.wasm"));
const runtime = readFileSync(join(buildRoot, "runtime.wasm"));
const request = compilerSources();
const options = {
  entryPath: request.entry,
  files: Object.fromEntries(
    request.files.map(({ file, source }) => [file, source]),
  ),
  optimizationLevel: "voyd",
};
const probes = profile ? await import("./phase-probes.mjs") : null;
const seed = await readSeed();
const seedBytes = readFileSync(pinned);
assert.equal(fingerprint(seedBytes), seed.hash);
const controls = [
  {
    name: "seed",
    compiler: seedBytes,
    runtime: seed.runtime,
    expected: readFileSync(join(buildRoot, "stage1.wasm")),
  },
  { name: "voyd", compiler: bytes, runtime, expected: bytes },
].map(({ name, compiler, runtime, expected }) => ({
  name,
  expected,
  sdk: createSelfHostedCompiler({
    compilerCache: "none",
    compiler: probes ? probes.instrument(compiler) : compiler,
    runtime,
  }),
}));
const results = {
  revision: revision(),
  node: process.version,
  v8: process.versions.v8,
  os: process.platform + " " + release(),
  cpu: cpus()[0].model,
  compiler: fingerprint(bytes),
  seed: seed.hash,
  seedRuntime: fingerprint(seed.runtime),
  source: fingerprint(JSON.stringify(request)),
  runtime: fingerprint(runtime),
  files: request.files.length,
  profile,
  optimizationLevel: options.optimizationLevel,
  parserCache: false,
  artifacts: {},
  warmups: [],
  samples: [],
};
const orders = [controls, controls.toReversed()];
const warmup = quick ? 0 : 3;
const runs = quick ? 1 : 12;
const first = new Map();
for (let round = -warmup; round < runs; round++) {
  for (const { name: mode, sdk, expected } of orders[
    (round + warmup) % orders.length
  ]) {
    probes?.start();
    const start = performance.now();
    const output = await sdk.compile(options);
    const ms = performance.now() - start;
    const timings = probes?.finish(ms);
    if (!output.success) throw Error(JSON.stringify(output.diagnostics));
    if (timings)
      assert.equal(timings.parsed, Object.keys(output.analysis.sources).length);
    const { wasm, module } = output;
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    assert(expected.equals(wasm), mode + " differs from bootstrap");
    const artifact = {
      bytes: wasm.length,
      sha256: fingerprint(wasm),
      sources: Object.keys(output.analysis.sources).length,
    };
    if (first.has(mode)) assert.deepEqual(artifact, results.artifacts[mode]);
    else {
      first.set(mode, output);
      results.artifacts[mode] = artifact;
    }
    const sample = { round, mode, ms, ...timings };
    results[round < 0 ? "warmups" : "samples"].push(sample);
    console.log(JSON.stringify(sample));
  }
}
for (const [name, program] of first) {
  const result = await program.run({
    entryName: "compile",
    args: [request, runtime],
  });
  assert.equal(result.success, true, JSON.stringify(result.diagnostics));
  assert(bytes.equals(result.wasm), name + " failed to reproduce stage 3");
}
const rows = controls.map(({ name }) => {
  const samples = results.samples.filter((s) => s.mode === name);
  return {
    name,
    median: median(samples.map((s) => s.ms)),
    ...Object.fromEntries(
      Object.keys(samples[0].phases ?? {}).map((key) => [
        key,
        median(samples.map((s) => s.phases[key])),
      ]),
    ),
  };
});
console.table(rows);
writeFileSync(
  join(
    out,
    (profile ? "phases" : "controls") + (quick ? "-quick" : "") + ".json",
  ),
  JSON.stringify(results, null, 2) + "\n",
);
