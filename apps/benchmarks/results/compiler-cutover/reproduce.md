# Reproduce the historical SDK comparison

Use Node 26 and npm 11 on a quiet machine. Start in the repository root at
the revision that added [this report](README.md). A full Git history is
needed for the old default SDK and the frozen input. Install each SDK with
its own lockfile. The historical implementation stays in a temporary clone.
The script below uses `stdin` so ES module resolution starts at the current
checkout. Compare `buildMs`, `runMs` and the median by SDK of `fullMs`,
`editMs` and `peakKiB` with the [recorded samples](samples.json).

```sh
set -eu
npm ci
npm run build
export OLD="$(mktemp -d)" WORKLOAD="$(mktemp -d)"
git clone --local --no-hardlinks . "$OLD"
git -C "$OLD" switch --detach e5bca588485bbef05c5500690db9a11453d5f63f
(cd "$OLD" && npm ci && npm run build)
git archive e8e93759533730c284f1cf320c78a5ace759c45c:packages/compiler/selfhost/src | tar -xf - -C "$WORKLOAD"
out=apps/benchmarks/out/compiler-cutover
mkdir -p "$out"
cat > "$out/compare.mjs" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { release, cpus } from "node:os";
import { compilerVersions } from "./scripts/selfhost/compiler-edit.mjs";
import { compilerSources } from "./scripts/selfhost/driver.mjs";
import { fingerprint } from "./scripts/selfhost/inputs.mjs";
import { median } from "./apps/benchmarks/runner/stats.mjs";
import { generate } from "./apps/benchmarks/selfhost/corpus.mjs";
import { render } from "./apps/benchmarks/javascript/ray.mjs";

const { OLD, WORKLOAD, SESSION } = process.env;
const read = (file) => readFileSync(file, "utf8");
const request = compilerSources(WORKLOAD);
const baseline = JSON.parse(
  read("apps/benchmarks/results/selfhost-regression/baseline.json"),
);
const source = fingerprint(JSON.stringify(request));
assert.equal(source, baseline.source);
const [original, edit] = compilerVersions(request);
const dirs = { before: OLD, after: process.cwd() };
const load = async (name) =>
  (
    await import(
      pathToFileURL(resolve(dirs[name], "packages/sdk/dist/node.js"))
    )
  ).createSdk;
const output = (program) => {
  assert(program.success, JSON.stringify(program.diagnostics));
  return fingerprint(program.wasm);
};
const meta = {
  node: process.version,
  v8: process.versions.v8,
  os: process.platform + " " + release(),
  cpu: cpus()[0].model,
  source,
};

if (SESSION) {
  // A separate process includes only the selected SDK.
  const create = await load(SESSION);
  const fresh = create({ compilerCache: "none" });
  const retained = create({ compilerCache: "memory" });
  const hashes = [];
  async function build(compiler, index) {
    const start = performance.now();
    const result = await compiler.compile({
      ...[original, edit][index],
      optimizationLevel: "voyd",
    });
    const ms = performance.now() - start;
    const hash = output(result);
    hashes[index] ??= hash;
    assert.equal(hash, hashes[index]);
    return ms;
  }
  const setup = [await build(fresh, 0), await build(fresh, 1)];
  assert.notEqual(...hashes);
  const full = [],
    edits = [];
  for (let i = 0; i < 10; i++) {
    if (i % 2 === 0) full.push(await build(fresh, 0));
    edits.push(await build(retained, i % 2));
    if (i % 2 === 1) full.push(await build(fresh, 0));
  }
  const peakKiB = process.resourceUsage().maxRSS;
  console.log(
    JSON.stringify({
      ...meta,
      sdk: SESSION,
      hashes,
      setup,
      full,
      edits,
      peakKiB,
      fullMs: median(full.slice(3)),
      editMs: median(edits.slice(3)),
    }),
  );
} else {
  const compilers = {};
  for (const name of Object.keys(dirs))
    compilers[name] = (await load(name))({ compilerCache: "none" });
  const sourceInput = (file) => ({
    entryPath: "/src/main.voyd",
    source: read("apps/benchmarks/" + file),
  });
  const inputs = {
    bytecode: sourceInput("selfhost/compiler.voyd"),
    ray: sourceInput("voyd/ray.voyd"),
    compiler: original,
  };
  const frames = [0, 1].map((phase) => render(320, 180, phase));
  const input = generate(1024, 17);
  const data = [];
  for (const [workload, project] of Object.entries(inputs)) {
    const rows = [
      ["before", "voyd"],
      ["after", "release"],
      ["before", "release"],
      ["after", "voyd"],
    ].map(([sdk, optimizationLevel]) => ({
      workload,
      sdk,
      optimizationLevel,
      build: [],
      run: [],
    }));
    const modules = [];
    const large = workload === "compiler";
    for (let i = 0; i < (large ? 12 : 20); i++) {
      for (let j = 0; j < rows.length; j++) {
        const k = (i + j) % rows.length,
          row = rows[k];
        const start = performance.now();
        const result = await compilers[row.sdk].compile({
          ...project,
          optimizationLevel: row.optimizationLevel,
        });
        row.build.push(performance.now() - start);
        const hash = output(result);
        row.hash ??= hash;
        assert.equal(hash, row.hash);
        row.bytes = result.wasm.length;
        if (i === 0 && !large) modules[k] = result;
      }
    }
    for (const [k, row] of rows.entries()) {
      row.buildMs = median(row.build.slice(large ? 4 : 8));
      data.push(row);
      if (large) continue;
      const program = modules[k],
        w = new WebAssembly.Instance(program.module).exports;
      const bc = workload === "bytecode";
      if (bc) {
        const bytes = Buffer.from(input.source),
          b = w.$bytes(bytes.length);
        for (const [i, v] of bytes.entries()) w.$storeByte(b, i, v);
        w.load(
          w.$text(
            program.artifact.strings.indexOf("String"),
            b,
            0,
            bytes.length,
          ),
        );
        for (let i = 1; i <= 4; i++)
          assert.equal(w.run(0, i), input.expected[i - 1]);
      }
      for (let i = 0; i < 72; i++) {
        const start = performance.now();
        const result = bc ? w.run(0, 4) : w.render(320, 180, i % 2);
        row.run.push(performance.now() - start);
        if (bc) assert.equal(result, input.expected[3]);
        else {
          const frame = frames[i % 2];
          assert.equal(w.$byteLen(result), frame.length);
          for (let p = 0; p < frame.length; p++)
            if (w.$byte(result, p) !== frame[p]) assert.fail("pixel " + p);
        }
      }
      row.runMs = median(row.run.slice(36));
    }
  }
  console.log(JSON.stringify({ ...meta, data }));
}
JS
node --input-type=module < "$out/compare.mjs" > "$out/workloads.json"
for sdk in before after after before before after; do
  SESSION=$sdk node --input-type=module < "$out/compare.mjs"
done > "$out/sessions.jsonl"
```

The [self-hosted comparison](../selfhost-regression/README.md) is a
separate experiment. With the [native prerequisites](../../../../native/README.md)
installed and loopback networking available, run the following from the
current checkout.

```sh
npm run bootstrap:selfhost
npm run bench:regression -- --out apps/benchmarks/out/compiler-cutover/regression
```

The command exits nonzero on a missed threshold. Check `report.json` for
[all decisions and raw samples](regression.json), including failed checks.
