// Use the actual compiler modules, including the specialization index.
// A kernel is only comparable when both engines agree on its checksum
// and executed allocation counts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { buildRunner, measureKernels } from "./kernels.mjs";

const out = "apps/benchmarks/out/identities";
const path = join(buildRoot, "stage3.wasm");
const source = readFileSync("apps/benchmarks/voyd/identities.voyd", "utf8");
const { files, root } = compilerSources();
const sdk = await loadSelfHostedCompiler(path, { compilerCache: "none" });
const result = await sdk.compile({
  source,
  entryPath: root + "/identities.voyd",
  files: Object.fromEntries(files.map((file) => [file.file, file.source])),
  optimizationLevel: "voyd",
});
assert(result.success, JSON.stringify(result.diagnostics));
const n = 4096;
const warmup = 20;
const samples = 51;
const sum = { n, expected: (n * 63) / 2 };
const half = { n, expected: n / 2 };
const arity = { n, expected: 2 * n };
const entries = {
  lookup_name: sum,
  lookup_id: sum,
  equal_name: half,
  equal_id: half,
  parse_arguments: arity,
  stored_arguments: arity,
  substitute_name: sum,
  specialize_name: sum,
  specialize_vector: sum,
  specialize_index: sum,
};
mkdirSync(out, { recursive: true });
buildRunner();
const data = measureKernels({
  source,
  wasm: result.wasm,
  file: join(out, "identities"),
  entries,
  warmup,
  samples,
});
const report = {
  compiler: fingerprint(readFileSync(path)),
  node: process.version,
  v8: process.versions.v8,
  n,
  warmup,
  samples,
  data,
};
writeFileSync(
  join(out, "results.json"),
  JSON.stringify(report, null, 2) + "\n",
);
for (const name of Object.keys(entries)) {
  const entry = data[name];
  const allocations = Object.values(entry.counts).reduce((a, b) => a + b, 0);
  console.log(name, entry.v8MedianUs, entry.wasmtimeMedianUs, allocations);
}
