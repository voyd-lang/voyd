// Compare the same no-finalizer source across stages, then compare
// explicit restoration and suspended waits to their finally versions.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { buildRoot } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { buildRunner, measureKernels, wasmtime } from "./kernels.mjs";

const { values } = parseArgs({
  options: {
    before: { type: "string" },
    stage: { type: "string", default: buildRoot },
    out: { type: "string", default: "apps/benchmarks/out/cleanup" },
  },
});
const n = 50000,
  waits = 500,
  warmup = 100,
  samples = 101;
const report = {
  node: process.version,
  v8: process.versions.v8,
  n,
  waits,
  warmup,
  samples,
  programs: {},
};
const all = readFileSync("apps/benchmarks/voyd/cleanup.voyd", "utf8");
const control = all.slice(0, all.indexOf("pub fn restored"));
const bridge = readFileSync("apps/benchmarks/wasmtime/cleanup.wat", "utf8");
const direct = { n, expected: (n * (n - 1)) / 2 };
const waiting = (name) => ({
  n: waits,
  expected: (waits * (waits + 1)) / 2,
  driver: bridge.replaceAll("ENTRY", name),
});
mkdirSync(values.out, { recursive: true });
buildRunner();
for (const [id, stage, source] of [
  ["before", values.before, control],
  ["control", values.stage, control],
  ["cleanup", values.stage, all],
]) {
  if (!stage) continue;
  const path = join(stage, "stage3.wasm");
  const sdk = await loadSelfHostedCompiler(path, { compilerCache: "none" });
  const result = await sdk.compile({
    source,
    entryPath: "/src/cleanup.voyd",
    optimizationLevel: "voyd",
    emitWasmText: true,
  });
  assert(result.success, JSON.stringify(result.diagnostics));
  const entries = { manual: direct, waiting: waiting("waiting") };
  if (id === "cleanup") {
    entries.restored = direct;
    entries.suspended = waiting("suspended");
    const body = result.wasmText
      .split("\n (func ")
      .find(
        (f) =>
          f.startsWith("$fn.") && f.split("\n", 1)[0].includes("::restored "),
      );
    assert(body);
    assert.doesNotMatch(
      body.split("\n )", 1)[0],
      /guard_finally|guardFinally|control\.finally|struct\.new|array\.new/,
    );
  } else {
    assert(
      !WebAssembly.Module.exports(new WebAssembly.Module(result.wasm)).some(
        (e) => e.name === "$unwindPanic",
      ),
    );
  }
  const data = measureKernels({
    source,
    wasm: result.wasm,
    file: join(values.out, id),
    entries,
    warmup,
    samples,
  });
  if (id === "cleanup") {
    assert.deepEqual(data.restored.counts, data.manual.counts);
    data.startup = wasmtime(
      join(values.out, id + "-probe.wasm"),
      "restored",
      1,
      0,
    ).counts;
    assert.deepEqual(data.restored.counts, data.startup);
  }
  report.programs[id] = { compiler: fingerprint(readFileSync(path)), ...data };
}
const { before, control: plain } = report.programs;
if (before)
  for (const name of ["manual", "waiting"])
    assert.deepEqual(plain[name].counts, before[name].counts);
const output = JSON.stringify(report, null, 2);
writeFileSync(join(values.out, "results.json"), output + "\n");
console.log(output);
