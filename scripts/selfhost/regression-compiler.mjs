// One process per round. Time public SDK calls before loading the probes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compilerProject, compilerVersions } from "./compiler-edit.mjs";
import { compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const [stage, input, editCache] = process.argv.slice(2);
const request = JSON.parse(readFileSync(input));
const versions = compilerVersions(request).map((project) => ({
  ...project,
  optimizationLevel: "voyd",
}));
const file = join(stage, "stage3.wasm");
const start = performance.now();
const { loadSelfHostedCompiler, createSelfHostedCompiler } =
  await import("@voyd-lang/sdk/selfhost");
const full = await loadSelfHostedCompiler(file, { compilerCache: "none" });
const ready = performance.now();
const first = await full.compile(versions[0]);
const coldMs = performance.now() - ready;
const setupMs = ready - start;
const output = (result) => {
  assert(result.success, JSON.stringify(result.diagnostics));
  return fingerprint(result.wasm);
};
const hashes = [output(first), output(await full.compile(versions[1]))];
assert.notEqual(...hashes);
const edit = await loadSelfHostedCompiler(file, { compilerCache: editCache });
const rows = { full: { cache: "none" }, edit: { cache: editCache } };
for (const row of Object.values(rows))
  Object.assign(row, { warmup: [], samples: [] });
for (let i = 0; i < 10; i++) {
  for (const [mode, sdk] of i % 2
    ? [
        ["edit", edit],
        ["full", full],
      ]
    : [
        ["full", full],
        ["edit", edit],
      ]) {
    const version = mode === "edit" ? i % 2 : 0;
    const t = performance.now();
    const result = await sdk.compile(versions[version]);
    const ms = performance.now() - t;
    assert.equal(
      output(result),
      hashes[version],
      mode + " output differs from fresh build",
    );
    rows[mode][i < 3 ? "warmup" : "samples"].push(ms);
    if (mode === "edit" && i >= 3) {
      const stats = await sdk.parseCacheStats();
      if (editCache === "memory")
        assert.equal(
          stats?.parsed,
          1,
          "Expected one re-parsed module per edit",
        );
      rows.edit.stats ??= stats;
      assert.deepEqual(stats, rows.edit.stats);
    }
  }
}
const peakKiB = process.resourceUsage().maxRSS;

// Time the actual SDK post-link pass on an identical linked input. Exclude
// the module import and check against the complete release path separately.
const { postLink } =
  await import("../../packages/sdk/dist/selfhost/post-link.js");
const release = output(
  await full.compile({ ...versions[0], optimizationLevel: "release" }),
);
const postLinkMs = { cache: "none", warmup: [], samples: [] };
for (let i = 0; i < 5; i++) {
  const t = performance.now();
  const result = postLink(first.wasm);
  const ms = performance.now() - t;
  assert.equal(fingerprint(result.wasm), release);
  postLinkMs[i < 2 ? "warmup" : "samples"].push(ms);
}
const releasePeakKiB = process.resourceUsage().maxRSS;
const probes = await import("./phase-probes.mjs");
const runtime = readFileSync(join(stage, "runtime.wasm"));
const profile = createSelfHostedCompiler({
  compiler: probes.instrument(readFileSync(file)),
  runtime,
  compilerCache: "none",
});
const phases = { cache: "none", warmup: [], samples: [] };
for (let i = 0; i < 7; i++) {
  probes.start("voyd");
  const t = performance.now();
  const result = await profile.compile(versions[0]);
  const times = probes.finish(performance.now() - t);
  assert.equal(output(result), hashes[0]);
  assert.equal(times.parsed, Object.keys(result.analysis.sources).length);
  phases[i < 2 ? "warmup" : "samples"].push(times.phases);
}

// Storage counters use a separately compiled instrumented copy of the
// producer. It must still emit byte-identical code for the frozen project.
const instrumented = await full.compile({
  ...compilerProject(compilerSources()),
  optimizationLevel: "voyd",
  instrument: true,
});
assert(instrumented.success, JSON.stringify(instrumented.diagnostics));
const { value, ...counts } = await instrumented.measure({
  entryName: "compile",
  args: [request, runtime],
});
assert.equal(output(value), hashes[0]);
console.log(
  JSON.stringify({
    setupMs,
    coldMs,
    peakKiB,
    releasePeakKiB,
    hashes,
    release,
    ...rows,
    postLinkMs,
    phases,
    counts,
    linkedBytes: first.wasm.length,
  }),
);
