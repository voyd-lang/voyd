// Public SDK wall times. Start each cold sample in a new process. In a
// warm process, alternate both compilers and verify every edit against a
// fresh build. Keep verification and statistics queries off the clock.
// Measure check-only separately, without creating or validating a module.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import { median } from "../../apps/benchmarks/runner/stats.mjs";
import { editorProject } from "../../tests/performance/scripts/editor-project.mjs";
import { compilerVersions } from "./compiler-edit.mjs";
import { compilerSources } from "./driver.mjs";
import { fingerprint, readBuild, runtimeInputs } from "./inputs.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean" },
    out: { type: "string", default: "apps/benchmarks/out/incremental" },
    child: { type: "string" },
    project: { type: "string" },
  },
});
const request = compilerSources();
const compilers = ["Seed", "Voyd"];
const projects = ["tiny", "compiler", "workspace", "declarations", "shifted"];
if (values.project && !projects.includes(values.project))
  throw Error("Expected --project " + projects.join(", "));

function inputs(project) {
  if (project === "tiny")
    return [42, 43].map((value) => ({
      entryPath: "/src/main.voyd",
      files: {
        "/src/main.voyd":
          "use src::lib::answer\npub fn main() -> i32 = answer()\n",
        "/src/lib.voyd": `fn offset() -> i32 = 2\npub fn answer() -> i32 = offset() + ${value - 2}\n`,
      },
    }));
  if (project === "workspace") {
    const { entryPath, modules, openDocuments, file, leaf } = editorProject();
    const last = modules.at(-1);
    // Edit the last leaf so the return value changes. No declaration
    // inside this single-function file survives the edit.
    return [0, 1].map((version) => ({
      entryPath,
      files: {
        ...Object.fromEntries(openDocuments),
        [file(last)]: leaf(last, version),
      },
    }));
  }
  if (project === "declarations" || project === "shifted") {
    // Identical programs except for a space in the edited expression.
    // The space moves every later source span by one UTF-16 unit.
    const declarations = Array.from(
      { length: 1_000 },
      (_, i) =>
        `/// Example function ${i}\nfn answer_${i}(n: i32) -> i32 = n + ${i}`,
    );
    declarations.push("pub fn main() -> i32 = answer_500(0)");
    return [0, 1].map((version) => {
      const gap = project === "shifted" && version ? " " : "";
      declarations[500] = `/// Example function 500\nfn answer_500(n: i32) -> i32 = n + ${gap}${version}`;
      return {
        entryPath: "/src/main.voyd",
        files: { "/src/main.voyd": declarations.join("\n") + "\n" },
      };
    });
  }
  assert.equal(project, "compiler");
  return compilerVersions(request);
}

async function load(compiler, compilerCache) {
  if (compiler === "Voyd") {
    const { loadSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
    return loadSelfHostedCompiler(undefined, { compilerCache });
  }
  // The earlier TypeScript compiler cannot parse unsigned literals in
  // the current project. Use the exact verified producer from bootstrap.
  assert.equal(compiler, "Seed");
  const { readSeed } = await import("./seed.mjs");
  const { createSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
  const seed = await readSeed();
  return createSelfHostedCompiler({
    compiler: seed.compiler,
    runtime: seed.runtime,
    compilerCache,
  });
}

function digest(result) {
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  return fingerprint(result.wasm);
}

if (values.child) {
  const [options] = inputs(values.project);
  const start = performance.now();
  const sdk = await load(values.child, "memory");
  const loaded = performance.now();
  const result = await sdk.compile(options);
  const end = performance.now();
  console.log(
    JSON.stringify({
      loadMs: loaded - start,
      compileMs: end - loaded,
      totalMs: end - start,
      hash: digest(result),
    }),
  );
  process.exit(0);
}

// A package build installs its own verified fixed point. A separate
// development bootstrap may be absent, or belong to a different checkout.
const installed = fileURLToPath(
  import.meta.resolve("@voyd-lang/sdk/selfhost/compiler.wasm"),
);
const build = readBuild(installed);
const canonical = readFileSync(installed);
assert(
  build.compiler === fingerprint(canonical) &&
    build.sources === fingerprint(JSON.stringify(request)) &&
    build.inputs === runtimeInputs(),
  "Run npm run build to refresh the packaged compiler",
);
const { readSeed } = await import("./seed.mjs");
const report = {
  revision: revision(),
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0].model,
  os: process.platform + " " + release(),
  compiler: fingerprint(canonical),
  seed: (await readSeed()).hash,
  source: fingerprint(JSON.stringify(request)),
  quick: !!values.quick,
  cold: [],
  check: [],
  warm: [],
};
mkdirSync(values.out, { recursive: true });
function save() {
  writeFileSync(
    join(values.out, "incremental.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}

// Two opposite orders at each rotation put every variant in each
// position equally often and balance the order of the two edits.
function order(rows, round) {
  const start = Math.floor(round / 2) % rows.length;
  const pair = [...rows.slice(start), ...rows.slice(0, start)];
  return round % 2 ? pair.reverse() : pair;
}

async function observe(row, version) {
  if (!row.sdk.parseCacheStats || row.mode === "uncached") return;
  const counts = await row.sdk.parseCacheStats();
  assert.equal(counts.parsed, row.mode === "edit" ? 1 : 0);
  assert(counts.reused > 0);
  if (counts.parsed) {
    const expected = { workspace: 0, declarations: 1_000, shifted: 500 }[
      row.project
    ];
    if (expected !== undefined)
      assert.equal(counts.reusedDeclarations, expected);
    else assert(counts.reusedDeclarations > 0);
  }
  row.cache ??= counts;
  assert.deepEqual(counts, row.cache);
  const stats = await row.sdk.semanticCacheStats();
  if (row.compiler === "Seed" && !stats) return;
  assert(stats);
  row.semantics ??= [];
  row.semantics[version] ??= stats;
  assert.deepEqual(stats, row.semantics[version]);
  if (row.mode === "unchanged") assert.equal(stats.checkedBodies, 0);
  if (row.kind === "check") assert.equal(stats.emitted, 0);
}

async function checkProject(project, versions) {
  const level = "voyd";
  const inputs = versions.map((options) => ({
    ...options,
    optimizationLevel: level,
  }));
  const reference = await load("Voyd", "none");
  const checked = [];
  for (const input of inputs) checked.push(await reference.check(input));
  const rows = [];
  for (const mode of ["uncached", "unchanged", "edit"]) {
    const sdk = await load("Voyd", mode === "uncached" ? "none" : "memory");
    rows.push({
      kind: "check",
      project,
      level,
      compiler: "Voyd",
      mode,
      sdk,
      warmup: [],
      runs: [],
    });
  }
  const warmup = values.quick ? 2 : project === "tiny" ? 24 : 6;
  const samples = values.quick ? 2 : project === "tiny" ? 60 : 18;
  for (let i = 0; i < warmup + samples; i++) {
    for (const row of order(rows, i)) {
      const version = row.mode === "unchanged" ? 0 : i % 2;
      const start = performance.now();
      const analysis = await row.sdk.check(inputs[version]);
      const ms = performance.now() - start;
      (i < warmup ? row.warmup : row.runs).push(ms);
      assert.deepEqual(analysis, checked[version]);
      if (i >= warmup) await observe(row, version);
    }
  }
  for (const row of rows) {
    delete row.sdk;
    row.medianMs = median(row.runs);
  }
  report.check.push(...rows);
  save();
  console.table(
    rows.map(({ kind, mode, medianMs, semantics }) => ({
      project,
      kind,
      mode,
      ms: medianMs.toFixed(2),
      checkedBodies: semantics?.[0]?.checkedBodies,
    })),
  );
  return checked;
}

for (const project of values.project ? [values.project] : projects) {
  const versions = inputs(project);
  const cold = compilers.map((compiler) => ({ compiler, project, runs: [] }));
  for (let i = 0; i < (values.quick ? 1 : 6); i++) {
    for (const row of order(cold, i)) {
      const output = execFileSync(
        process.execPath,
        [import.meta.filename, "--child", row.compiler, "--project", project],
        { encoding: "utf8" },
      );
      const run = JSON.parse(output);
      row.hash ??= run.hash;
      assert.equal(run.hash, row.hash);
      row.runs.push(run);
    }
  }
  report.cold.push(...cold);
  console.table(
    cold.map(({ compiler, runs }) => ({
      project,
      compiler,
      firstMs: median(runs.map((r) => r.totalMs)).toFixed(2),
    })),
  );
  const checked = await checkProject(project, versions);
  for (const level of ["none", "voyd", "release"]) {
    const rows = [];
    for (const mode of ["uncached", "unchanged", "edit"]) {
      for (const compiler of compilers) {
        const sdk = await load(
          compiler,
          mode === "uncached" ? "none" : "memory",
        );
        rows.push({
          project,
          level,
          compiler,
          mode,
          sdk,
          warmup: [],
          runs: [],
        });
      }
    }
    const hashes = new Map();
    const warmup = values.quick ? 2 : project === "tiny" ? 24 : 4;
    const samples = values.quick ? 2 : project === "tiny" ? 60 : 12;
    for (let i = 0; i < warmup + samples; i++) {
      for (const row of order(rows, i)) {
        const version = row.mode === "unchanged" ? 0 : i % 2;
        const options = { ...versions[version], optimizationLevel: level };
        const t = performance.now();
        const result = await row.sdk.compile(options);
        const ms = performance.now() - t;
        (i < warmup ? row.warmup : row.runs).push(ms);
        const key = row.compiler + version;
        const hash = digest(result);
        if (!hashes.has(key)) {
          hashes.set(key, hash);
          if (project !== "compiler") {
            const base = project === "tiny" ? 42 : 0;
            assert.equal(
              await result.run({ entryName: "main" }),
              base + version,
            );
          } else if (row.compiler === "Voyd" && level === "voyd" && !version) {
            assert(canonical.equals(result.wasm), "Fixed point changed");
          }
        }
        assert.equal(
          hash,
          hashes.get(key),
          key + " output changed with cache policy",
        );
        if (level === "none" && !version)
          assert.equal(
            hash,
            cold.find((r) => r.compiler === row.compiler).hash,
          );
        if (row.compiler === "Voyd")
          assert.deepEqual(result.analysis, checked[version]);
        if (i >= warmup) await observe(row, version);
      }
    }
    for (const row of rows) {
      delete row.sdk;
      row.medianMs = median(row.runs);
      row.outputs = [0, 1].map((i) => hashes.get(row.compiler + i));
      assert.notEqual(...row.outputs);
      if (row.mode === "unchanged") row.outputs.pop();
    }
    report.warm.push(...rows);
    save();
    console.table(
      rows.map(({ compiler, mode, medianMs, cache }) => ({
        project,
        level,
        compiler,
        mode,
        ms: medianMs.toFixed(2),
        reused: cache?.reused,
      })),
    );
  }
}
