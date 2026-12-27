import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { median } from "../../apps/benchmarks/runner/stats.mjs";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import binaryen from "binaryen";
import { parseArgs } from "node:util";

// Run this comparison separately from the SDK benchmark. Suppress the
// seed's final dead-code cleanup for the strict control. Validation,
// assembly, source maps and all Voyd passes still run on each build.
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
const { createSdk } = await import("@voyd-lang/sdk");
const { createSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
const ts = createSdk({ compilerCache: "none" });
const guest = createSelfHostedCompiler({
  compilerCache: "none",
  compiler: profile ? probes.instrument(bytes) : bytes,
  runtime,
});
let mode = null,
  assembly = 0,
  cleanup = 0;
const parseText = binaryen.parseText;
binaryen.parseText = (...args) => {
  if (mode) probes?.mark("assembleText");
  const mod = parseText(...args);
  if (mode) probes?.mark("runtime");
  if (mode) {
    assembly++;
    const passes = mod.runPasses;
    mod.optimize = () => assert.fail("Unexpected Binaryen optimization");
    mod.runPasses = (list) => {
      assert.deepEqual(list, ["remove-unused-module-elements"]);
      cleanup++;
      if (mode === "standard") return passes(list);
    };
  }
  return mod;
};
const results = {
  revision: revision(),
  node: process.version,
  v8: process.versions.v8,
  os: process.platform + " " + release(),
  cpu: cpus()[0].model,
  compiler: fingerprint(bytes),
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
const names = profile ? ["strict", "voyd"] : ["strict", "voyd", "standard"];
const orders =
  names.length === 3
    ? [
        [0, 1, 2],
        [2, 1, 0],
        [1, 2, 0],
        [0, 2, 1],
        [2, 0, 1],
        [1, 0, 2],
      ]
    : [
        [0, 1],
        [1, 0],
      ];
const warmup = quick ? 0 : 3;
const runs = quick ? 1 : 12;
const first = new Map();
for (let round = -warmup; round < runs; round++) {
  for (const index of orders[
    (round + orders.length * warmup) % orders.length
  ]) {
    mode = names[index];
    assembly = 0;
    cleanup = 0;
    const sdk = mode === "voyd" ? guest : ts;
    probes?.start(mode);
    const start = performance.now();
    const output = await sdk.compile(options);
    const ms = performance.now() - start;
    const timings = probes?.finish(ms);
    if (!output.success) throw Error(JSON.stringify(output.diagnostics));
    assert.equal(assembly, mode === "voyd" ? 0 : 1);
    assert.equal(cleanup, assembly);
    if (timings)
      assert.equal(timings.parsed, Object.keys(output.analysis.sources).length);
    const { wasm, module } = output;
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    if (mode === "voyd") assert(bytes.equals(wasm));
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
    mode = null;
  }
}
if (first.has("standard"))
  assert.deepEqual(
    first.get("strict").artifact,
    first.get("standard").artifact,
  );
for (const [name, program] of first) {
  const result = await program.run({
    entryName: "compile",
    args: [request, runtime],
  });
  assert.equal(result.success, true, JSON.stringify(result.diagnostics));
  assert(bytes.equals(result.wasm), name + " failed to reproduce stage 3");
}
const rows = names.map((name) => {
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
