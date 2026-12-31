// Compare producers on a pinned source tree. Only a reviewed change to
// the checked-in report can advance the cumulative baseline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import { buildRoot, compilerSources } from "./driver.mjs";
import { readBuild, fingerprint, runtimeInputs } from "./inputs.mjs";
import { compare, summarize } from "./regression-policy.mjs";
import { programs } from "./regression-programs.mjs";

const { values } = parseArgs({
  options: {
    record: { type: "boolean" },
    "compiler-only": { type: "boolean" },
    "no-reuse": { type: "boolean" },
    out: { type: "string", default: "apps/benchmarks/out/regression" },
    baseline: {
      type: "string",
      default: "apps/benchmarks/results/selfhost-regression/baseline.json",
    },
    source: { type: "string" },
  },
});
const out = resolve(values.out);
const path = join(out, "report.json");
assert.notEqual(
  path,
  resolve(values.baseline),
  "Choose a separate output for the candidate",
);
mkdirSync(out, { recursive: true });
const frozen = values.record
  ? undefined
  : JSON.parse(readFileSync(values.baseline));
if (values.source && frozen) throw Error("--source only applies to --record");
if (values.record && values["no-reuse"])
  throw Error("Cannot record a disabled cache as a baseline");
const sourceRevision =
  values.source ?? frozen?.sourceRevision ?? git("rev-parse", "HEAD").trim();
assert.match(sourceRevision, /^[a-f0-9]{40}$/);
// The compiler at this pin accepted both spellings of an if clause.
// Current compilers require the colon directly after the condition.
const clauseRevision = "e8e93759533730c284f1cf320c78a5ace759c45c";
const input = join(out, "request.json");
const request = project(sourceRevision);
const original = fingerprint(JSON.stringify(request));
if (sourceRevision === clauseRevision) {
  for (const file of request.files)
    file.source = file.source.replaceAll(" then:", ":");
}
writeFileSync(input, JSON.stringify(request));
const source = fingerprint(JSON.stringify(request));
// Keep the original budgets. The same producer, remeasured on the
// corrected syntax, pins all four inputs including the three applications.
let control = frozen;
if (original !== source && frozen?.source === original) {
  control = JSON.parse(
    readFileSync("apps/benchmarks/results/selfhost-regression/clauses.json"),
  );
  console.log(
    "Using the clause migration at",
    source,
    "with the original limits",
  );
}
const stage = join(buildRoot, "stage3.wasm");
const build = readBuild(stage);
assert(
  build.sources === fingerprint(JSON.stringify(compilerSources())) &&
    build.inputs === runtimeInputs(),
  "Rebuild with npm run bootstrap:selfhost before measuring",
);
for (const [key, name] of [
  ["compiler", "stage3"],
  ["runtime", "runtime"],
  ["instrumented", "runtime-instrumented"],
])
  assert.equal(
    fingerprint(readFileSync(join(buildRoot, name + ".wasm"))),
    build[key],
    name + " hash mismatch",
  );
const compilerOnly = !!values["compiler-only"];
const environment = {
  cpu: cpus()[0].model,
  arch: process.arch,
  os: process.platform + " " + release(),
  node: process.version,
  v8: process.versions.v8,
  wasmtime: readFileSync("apps/benchmarks/native/Cargo.lock", "utf8").match(
    /name = "wasmtime"\nversion = "([^"]+)"/,
  )[1],
  rust: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
  nodeOptions: process.env.NODE_OPTIONS ?? "",
};
const report = {
  format: 1,
  date: new Date().toISOString(),
  revision: revision(),
  environment,
  sourceRevision,
  source,
  ...(original === source ? {} : { originalSource: original }),
  producer: { name: "Voyd", ...build },
  protocol: {
    compiler: "voyd",
    programs: "release",
    compilerEngine: "V8",
    programCache: "none",
    heap: {
      V8: "default",
      Wasmtime: "copying JIT, default heap, 256 KiB minimum for bound handlers",
    },
  },
  compilerOnly,
  rounds: [],
};
const save = () => writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
const child = (name, ...args) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/selfhost/" + name + ".mjs", ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
if (control) assert.equal(source, control.source, "Pinned workload changed");
report.allocations = child("allocations", "--request", input);
assert.equal(report.allocations.source, source);
assert.equal(report.allocations.compiler, build.compiler);
for (let i = 0; i < 3; i++) {
  console.log("Measuring round", i + 1, "for", build.compiler);
  const compiler = child(
    "regression-compiler",
    buildRoot,
    input,
    values["no-reuse"] ? "none" : "memory",
  );
  assert.equal(compiler.hashes[0], report.allocations.output);
  if (source === build.sources)
    assert.equal(compiler.hashes[0], build.compiler, "Not a fixed point");
  const apps = compilerOnly
    ? undefined
    : await programs({ stage: buildRoot, out, reverse: i % 2 === 1 });
  if (i) {
    const before = report.rounds[0];
    assert.deepEqual(compiler.counts, before.compiler.counts);
    assert.deepEqual(compiler.hashes, before.compiler.hashes);
    assert.equal(compiler.release, before.compiler.release);
    assert.deepEqual(apps?.artifacts, before.apps?.artifacts);
  }
  report.rounds.push({ compiler, apps });
  report.metrics = summarize(report);
  save();
  if (!frozen) continue;
  const result = compare(frozen, report, { control });
  report.comparison = result;
  save();
  if (i === 0 && !result.some((row) => row.verdict === "repeat")) break;
}
if (frozen) {
  console.table(report.comparison);
  if (report.comparison.some((row) => row.verdict === "fail"))
    process.exitCode = 1;
} else console.table(report.metrics);
console.log("Raw samples and decisions:", path);

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}
function project(ref) {
  const temp = mkdtempSync(join(out, "project-"));
  try {
    // Frozen workloads can predate the move. Older revisions also had
    // a TypeScript src directory, so check for the Voyd entry itself.
    const directory = git(
      "ls-tree",
      "--name-only",
      ref,
      "packages/compiler/src/compiler.voyd",
    ).trim()
      ? "packages/compiler/src"
      : "packages/compiler/selfhost/src";
    const tree = execFileSync("git", ["archive", ref + ":" + directory], {
      maxBuffer: 16 << 20,
    });
    execFileSync("tar", ["-xf", "-", "-C", temp], { input: tree });
    return compilerSources(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
