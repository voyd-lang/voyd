// Profile the public SDK in a separate process so CPU sampling never
// contributes to the build medians in benchmark.mjs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const {
  values: { level, out, cache },
} = parseArgs({
  options: {
    level: { type: "string", default: "voyd" },
    cache: { type: "string", default: "none" },
    out: { type: "string", default: "apps/benchmarks/out/selfhost-parity" },
  },
});
assert(
  ["none", "voyd", "release"].includes(level),
  "Expected none, voyd or release",
);
const file = join(buildRoot, "stage3.wasm");
const bytes = readFileSync(file);
const sdk = await loadSelfHostedCompiler(file, { compilerCache: cache });
const name = cache === "none" ? level : level + "-" + cache;
const request = compilerSources();
const options = {
  entryPath: request.entry,
  files: Object.fromEntries(
    request.files.map(({ file, source }) => [file, source]),
  ),
  optimizationLevel: level,
};
async function build() {
  const result = await sdk.compile(options);
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  return result.wasm;
}
const reference = Buffer.from(await build());
if (level === "voyd") assert(bytes.equals(reference), "Fixed point changed");
for (let i = 0; i < 2; i++) assert(reference.equals(await build()));

const session = new Session();
session.connect();
const runs = 4;
const interval = 150;
const outputs = [];
let profile;
try {
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval });
  await session.post("Profiler.start");
  for (let i = 0; i < runs; i++) outputs.push(await build());
  ({ profile } = await session.post("Profiler.stop"));
} finally {
  session.disconnect();
}
for (const wasm of outputs)
  assert(reference.equals(wasm), "Compiler output changed");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, name + ".cpuprofile"), JSON.stringify(profile));

// V8 can add thousands of closely spaced entries to the timeline without
// taking another periodic CPU sample. Use each leaf's hit count, as in
// the bytecode benchmark. Count a recursive frame just once per hit.
const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
const parents = new Map();
for (const node of profile.nodes) {
  for (const id of node.children ?? []) parents.set(id, node.id);
}
const counts = new Map();
let samples = 0;
for (const { id, hitCount } of profile.nodes) {
  if (!hitCount) continue;
  samples += hitCount;
  const seen = new Set();
  for (
    let current = id;
    current !== undefined;
    current = parents.get(current)
  ) {
    const frame = nodes.get(current).callFrame;
    const name =
      frame.functionName.replace(/^(?:(?:entry|leaf)\.)?fn\.\d+\.src::/, "") ||
      "(anonymous)";
    if (seen.has(name)) continue;
    seen.add(name);
    const row = counts.get(name) ?? { name, self: 0, inclusive: 0 };
    if (current === id) row.self += hitCount;
    row.inclusive += hitCount;
    counts.set(name, row);
  }
}
const rows = [...counts.values()];
assert(samples > 0, "V8 did not report CPU samples");
assert.equal(
  rows.reduce((n, row) => n + row.self, 0),
  samples,
);
const top = (column) =>
  rows.toSorted((a, b) => b[column] - a[column]).slice(0, 40);
const summary = {
  node: process.version,
  level,
  cache,
  parseStats: await sdk.parseCacheStats(),
  compiler: fingerprint(bytes),
  source: fingerprint(JSON.stringify(request)),
  runs,
  intervalMicros: interval,
  samples,
  timelineEntries: profile.samples.length,
  elapsedMicros: profile.endTime - profile.startTime,
  self: top("self"),
  inclusive: top("inclusive"),
};
writeFileSync(
  join(out, name + "-profile.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
console.table(
  summary.self.slice(0, 12).map(({ name, self, inclusive }) => ({
    name,
    selfPercent: ((100 * self) / samples).toFixed(2),
    inclusivePercent: ((100 * inclusive) / samples).toFixed(2),
  })),
);
