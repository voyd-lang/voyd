// Diagnostic only. Keep forced collections out of the regression runner.
// Use --input with its request.json to pin the compiler workload.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import { compilerVersions } from "./compiler-edit.mjs";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const { values } = parseArgs({
  options: {
    stage: { type: "string", default: buildRoot },
    input: { type: "string" },
    edits: { type: "string", default: "200" },
  },
});
const edits = Number(values.edits);
assert(
  Number.isSafeInteger(edits) && edits > 0,
  "Expected a positive edit count",
);
assert(global.gc, "Run with node --expose-gc");

const stage = join(values.stage, "stage3.wasm");
const request = values.input
  ? JSON.parse(readFileSync(values.input, "utf8"))
  : compilerSources();
const versions = compilerVersions(request).map((input) => ({
  ...input,
  optimizationLevel: "voyd",
}));
const hashes = await fresh();
assert.notEqual(hashes[0], hashes[1]);
const before = await collect();
const samples = await session();
const released = await collect();
console.log(
  JSON.stringify(
    {
      revision: revision(),
      cpu: cpus()[0].model,
      os: [process.platform, release(), process.arch],
      node: process.version,
      compiler: fingerprint(readFileSync(stage)),
      runtime: fingerprint(readFileSync(join(values.stage, "runtime.wasm"))),
      source: fingerprint(JSON.stringify(request)),
      hashes,
      before,
      samples,
      released,
    },
    null,
    2,
  ),
);

async function fresh() {
  const sdk = await loadSelfHostedCompiler(stage, { compilerCache: "none" });
  return [await compile(sdk, 0), await compile(sdk, 1)];
}

async function session() {
  const sdk = await loadSelfHostedCompiler(stage, { compilerCache: "memory" });
  const checkpoints = new Set([0, 1, 10, 50, 100, edits]);
  const results = [];
  for (let i = 0; i <= edits; i++) {
    assert.equal(await compile(sdk, i % 2), hashes[i % 2]);
    if (!checkpoints.has(i)) continue;
    const memory = await collect();
    // Keep the session live through collection, including on the last edit.
    const stats = await sdk.semanticCacheStats();
    if (i > 0) {
      assert.equal(stats.checkedBodies, 1);
      assert.equal(stats.emitted, 1);
    }
    results.push({ edits: i, memory, stats });
  }
  return results;
}

async function compile(sdk, index) {
  const result = await sdk.compile(versions[index]);
  assert(result.success, JSON.stringify(result.diagnostics));
  return fingerprint(result.wasm);
}

async function collect() {
  for (let i = 0; i < 3; i++) {
    await setImmediate();
    global.gc();
  }
  return process.memoryUsage();
}
