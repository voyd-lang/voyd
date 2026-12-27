// Compare checked results, executed GC instructions and warm call times
// using one optimized application per compiler. No in-process SDK overhead.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { buildRunner, measureKernels, wasmtime } from "./kernels.mjs";
import { buildRoot } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const { values } = parseArgs({
  options: {
    before: { type: "string" },
    stage: { type: "string", default: buildRoot },
    out: { type: "string", default: "apps/benchmarks/out/representations" },
  },
});
const n = 50000,
  warmup = 200,
  samples = 101;
const report = {
  node: process.version,
  v8: process.versions.v8,
  n,
  warmup,
  samples,
  programs: {},
};
mkdirSync(values.out, { recursive: true });
buildRunner();
for (const [id, stage] of Object.entries({
  before: values.before,
  current: values.stage,
})) {
  if (!stage) continue;
  const path = join(stage, "stage3.wasm");
  const sdk = await loadSelfHostedCompiler(path, { compilerCache: "none" });
  report.programs[id] = { compiler: fingerprint(readFileSync(path)) };
  for (const [name, expected] of Object.entries({
    wrappers: (n * (n - 1)) / 2,
    tokens: n * 3,
  })) {
    const source = readFileSync(
      "apps/benchmarks/voyd/" + name + ".voyd",
      "utf8",
    );
    const result = await sdk.compile({
      source,
      entryPath: "/src/" + name + ".voyd",
      optimizationLevel: "voyd",
    });
    assert(result.success, JSON.stringify(result.diagnostics));
    const { wasm } = result;
    const file = join(values.out, id + "-" + name);
    const data = measureKernels({
      source,
      wasm,
      file,
      warmup,
      samples,
      entries: { raw: { n, expected }, packed: { n, expected } },
    });
    if (id === "current") {
      // Capacity checks may have different constant setup costs. Require
      // flat allocation counts when doubling the number of elements.
      for (const entry of ["raw", "packed"]) {
        const smaller = wasmtime(file + "-probe.wasm", entry, 1, n / 2);
        assert.deepEqual(
          smaller.counts,
          data[entry].counts,
          "Per-element allocation in " + entry,
        );
        assert(data[entry].counts["struct.new"] <= (name === "tokens" ? 8 : 4));
      }
    }
    report.programs[id][name] = data;
  }
}
const output = JSON.stringify(report, null, 2);
writeFileSync(join(values.out, "results.json"), output + "\n");
console.log(output);
