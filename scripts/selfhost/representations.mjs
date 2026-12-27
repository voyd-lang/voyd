// Compare checked results, executed GC instructions and warm call times
// using one optimized application per compiler. No in-process SDK overhead.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { binary } from "../../apps/benchmarks/wasmtime/build.mjs";
import { allocationProbe } from "./allocation-probe.mjs";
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
execFileSync(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "apps/benchmarks/wasmtime/Cargo.toml",
    "--target-dir",
    "apps/benchmarks/build/wasmtime",
  ],
  { stdio: "inherit" },
);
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
    const { instrumented, names } = allocationProbe(wasm);
    const file = join(values.out, id + "-" + name);
    writeFileSync(file + ".wasm", wasm);
    writeFileSync(file + "-probe.wasm", instrumented);
    const data = { wasm: fingerprint(wasm), source: fingerprint(source) };
    for (const entry of ["raw", "packed"]) {
      const probe = new WebAssembly.Instance(
        new WebAssembly.Module(instrumented),
      ).exports;
      assert.equal(probe[entry](n), expected);
      const counts = Object.fromEntries(
        names.map((k) => [k, Number(probe["@" + k].value)]),
      );
      const checked = wasmtime(file + "-probe.wasm", entry, 1);
      assert.deepEqual(checked.sums, [expected]);
      assert.deepEqual(checked.counts, counts);
      const exec = new WebAssembly.Instance(new WebAssembly.Module(wasm))
        .exports[entry];
      const times = [];
      for (let i = 0; i < warmup + samples; i++) {
        const start = performance.now();
        const answer = exec(n);
        times.push((performance.now() - start) * 1000);
        assert.equal(answer, expected);
      }
      const native = wasmtime(file + ".wasm", entry, warmup + samples);
      assert.deepEqual(native.sums, Array(warmup + samples).fill(expected));
      data[entry] = {
        expected,
        counts,
        v8MedianUs: median(times),
        wasmtimeMedianUs: median(native.us),
        wasmtimeHeapCapacity: native.heapCapacity,
      };
    }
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

function wasmtime(path, entry, runs, size = n) {
  return JSON.parse(
    execFileSync(binary, ["scalar", path, entry, String(size), String(runs)], {
      encoding: "utf8",
    }),
  );
}

function median(times) {
  const sorted = times.slice(warmup).sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}
