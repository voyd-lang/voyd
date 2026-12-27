// Compare identical SDK builds, then probe separate disposable copies.
// Instrumentation and Wasm execution are outside the timed intervals.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { generate } from "../../apps/benchmarks/selfhost/corpus.mjs";
import { buildRunner, measureKernels } from "./kernels.mjs";
import { compilerProject } from "./compiler-edit.mjs";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const { values } = parseArgs({
  options: {
    stage: { type: "string", default: buildRoot },
    out: { type: "string", default: "apps/benchmarks/out/costs" },
  },
});
const path = join(values.stage, "stage3.wasm");
const sdk = await loadSelfHostedCompiler(path, { compilerCache: "none" });
const example = {
  source: readFileSync("apps/benchmarks/voyd/costs.voyd", "utf8"),
};
const resolver = {
  source:
    readFileSync("apps/benchmarks/selfhost/compiler.voyd", "utf8") +
    `
pub fn measure(source: String) -> i32
  load(source)
  run(0, 4)
`,
};
const full = compilerProject(compilerSources());
const summary = {
  node: process.version,
  compiler: fingerprint(readFileSync(path)),
  reports: {},
};
let exampleWasm;
for (const [name, project] of Object.entries({ example, resolver, full })) {
  const samples = { plain: [], explained: [] };
  let expected, decisions;
  const rounds = name === "full" ? 9 : 31;
  for (let i = 0; i < rounds + 3; i++) {
    for (const explainCosts of i % 2 ? [true, false] : [false, true]) {
      const start = performance.now();
      const result = await compile(project, { explainCosts });
      const elapsed = performance.now() - start;
      expected ??= Buffer.from(result.wasm);
      assert(expected.equals(result.wasm), "Cost reporting changed the output");
      assert.equal("costs" in result, explainCosts);
      if (explainCosts) decisions = result.costs;
      if (i >= 3) samples[explainCosts ? "explained" : "plain"].push(elapsed);
    }
  }
  if (name === "example") exampleWasm = expected;
  if (name === "full") assert(expected.equals(readFileSync(path)));
  if (name === "resolver") {
    const symbolReads = decisions.filter(
      (row) =>
        row.owner.endsWith("::compile") &&
        row.ty.startsWith("Dict<") &&
        row.kind === "snapshot",
    );
    assert(
      symbolReads.some(
        (row) => row.certainty === "avoided" && row.reason.includes("disjoint"),
      ),
    );
    assert(!symbolReads.some((row) => row.certainty === "emitted"));
  }
  const plain = median(samples.plain),
    explained = median(samples.explained);
  summary.reports[name] = {
    rounds,
    plainMs: plain,
    explainedMs: explained,
    overheadMs: explained - plain,
    sites: decisions.length,
    output: fingerprint(expected),
  };
}

const program = await compile(example, {
  instrument: true,
  explainCosts: true,
});
summary.snapshot = [];
for (const write of [false, true]) {
  const result = await program.measure({
    entryName: "snapshot",
    args: [write],
  });
  assert.equal(result.value, write ? 12 : 11);
  assert.equal(result.fullTableCopies, Number(write));
  summary.snapshot.push({ write, ...result });
}
const compiler = await compile(resolver, { instrument: true });
summary.resolve = [];
for (const bindings of [1024, 2048, 4096]) {
  const { source, expected } = generate(bindings / 4, 17);
  const stats = await compiler.measure({
    entryName: "measure",
    args: [source],
  });
  assert.equal(stats.value, expected[3]);
  assert.equal(stats.fullTableCopies, 0);
  summary.resolve.push({ bindings, ...stats });
}

mkdirSync(values.out, { recursive: true });
buildRunner();
const entries = Object.fromEntries(
  Object.entries({
    direct: 42,
    captured: 42,
    scoped: 41,
    items: 43,
  }).map(([name, expected]) => [name, { n: 41, expected }]),
);
const probes = measureKernels({
  source: example.source,
  wasm: exampleWasm,
  file: join(values.out, "costs"),
  entries,
  warmup: 0,
  samples: 1,
});
summary.allocations = Object.fromEntries(
  Object.keys(entries).map((name) => [name, probes[name].counts]),
);
assert.deepEqual(summary.allocations.direct, summary.allocations.scoped);
assert(
  summary.allocations.captured["struct.new"] >
    summary.allocations.direct["struct.new"],
);
console.log(JSON.stringify(summary, null, 2));

async function compile(project, options) {
  const result = await sdk.compile({
    ...project,
    optimizationLevel: "voyd",
    ...options,
  });
  assert(result.success, JSON.stringify(result.diagnostics));
  return result;
}

function median(values) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
