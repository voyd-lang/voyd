// Compare the same source, host, and workload across the two backends.
// Keep wall time descriptive. Correctness and deterministic counters have
// separate checks so machine load cannot make an otherwise valid build fail.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createSdk } from "@voyd-lang/sdk";
import { wasmSections } from "@voyd-lang/lib/wasm-sections.js";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { generate } from "../../apps/benchmarks/selfhost/corpus.mjs";
import { render } from "../../apps/benchmarks/javascript/ray.mjs";
import { revision } from "../../apps/benchmarks/runner/build.mjs";
import { median } from "../../apps/benchmarks/runner/stats.mjs";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";

const {
  values: { quick, out, wasmtime },
} = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    wasmtime: { type: "boolean", default: false },
    out: { type: "string", default: "apps/benchmarks/out/selfhost-parity" },
  },
});
const stage = join(buildRoot, "stage3.wasm");
const compiler = await loadSelfHostedCompiler(stage, { compilerCache: "none" });
const seedSdk = createSdk({ compilerCache: "none" });
const variants = [
  {
    name: "TypeScript release",
    sdk: seedSdk,
    optimizationLevel: "release",
  },
  { name: "Voyd", sdk: compiler, optimizationLevel: "voyd" },
  { name: "Voyd + Binaryen", sdk: compiler, optimizationLevel: "release" },
  { name: "TypeScript Voyd", sdk: seedSdk, optimizationLevel: "voyd" },
];
const request = compilerSources();
const seed = readFileSync(join(buildRoot, "stage1.wasm"));
const canonical = readFileSync(stage);
const runtime = readFileSync(join(buildRoot, "runtime.wasm"));
const groups = quick ? 64 : 1024;
const input = generate(groups, 17);
const width = quick ? 96 : 320;
const height = quick ? 54 : 180;
const frames = [0, 1].map((phase) => render(width, height, phase));
const report = {
  revision: revision(),
  node: process.version,
  v8: process.versions.v8,
  os: process.platform + " " + release(),
  cpu: cpus()[0]?.model,
  quick,
  compiler: fingerprint(canonical),
  source: fingerprint(JSON.stringify(request)),
  runtime: fingerprint(runtime),
  instrumented: fingerprint(
    readFileSync(join(buildRoot, "runtime-instrumented.wasm")),
  ),
  compilerCache: "none",
  bindings: groups * 4,
  width,
  height,
  results: [],
};
await benchmark({
  workload: "Rebuild",
  options: {
    entryPath: request.entry,
    files: Object.fromEntries(request.files.map((f) => [f.file, f.source])),
  },
  warmup: quick ? 1 : 3,
  samples: quick ? 1 : 9,
  prepare(program) {
    const call = { entryName: "compile", args: [request, runtime] };
    function check(result) {
      assert.equal(result.success, true, JSON.stringify(result.diagnostics));
      assert(
        canonical.equals(result.wasm),
        "Compiler failed to reproduce the fixed point",
      );
    }
    return {
      run: () => program.run(call),
      check,
      async counters() {
        const { value, ...counts } = await program.measure(call);
        check(value);
        return counts;
      },
    };
  },
});
await benchmark({
  workload: "Bytecode",
  options: example("selfhost/compiler.voyd"),
  warmup: quick ? 3 : 36,
  samples: quick ? 3 : 36,
  prepare(program) {
    const w = new WebAssembly.Instance(program.module).exports;
    const data = Buffer.from(input.source);
    const bytes = w.$bytes(data.length);
    for (const [i, byte] of data.entries()) w.$storeByte(bytes, i, byte);
    w.load(
      w.$text(
        program.artifact.strings.indexOf("String"),
        bytes,
        0,
        data.length,
      ),
    );
    const run = () => w.run(0, 4);
    const check = (value) => assert.equal(value, input.expected[3]);
    return {
      run,
      check,
      preflight() {
        for (let i = 1; i < 4; i++)
          assert.equal(w.run(0, i), input.expected[i - 1]);
      },
      counters() {
        check(run());
        return metrics(w);
      },
    };
  },
});
await benchmark({
  workload: "Ray",
  options: example("voyd/ray.voyd"),
  warmup: quick ? 2 : 18,
  samples: quick ? 3 : 36,
  prepare(program) {
    const w = new WebAssembly.Instance(program.module).exports;
    return {
      run: (i) => w.render(width, height, i % 2),
      counters() {
        this.check(this.run(0), 0);
        return metrics(w);
      },
      check(pixels, i) {
        const frame = frames[i % 2];
        assert.equal(w.$byteLen(pixels), frame.length);
        for (let j = 0; j < frame.length; j++)
          if (w.$byte(pixels, j) !== frame[j])
            assert.fail("RGB mismatch at " + j);
      },
    };
  },
});
mkdirSync(out, { recursive: true });
const path = join(out, quick ? "quick.json" : "results.json");
writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
console.log("Verified samples saved to", path);

function metrics(w) {
  return Object.fromEntries(
    Object.entries(w)
      .filter(([key]) => key.startsWith("$metric."))
      .map(([key, measure]) => [key.slice(8), measure()]),
  );
}

function example(file) {
  return {
    entryPath: "/src/main.voyd",
    source: readFileSync("apps/benchmarks/" + file, "utf8"),
  };
}

async function build(variant, options, instrument = false) {
  const result = await variant.sdk.compile({
    ...options,
    optimizationLevel: variant.optimizationLevel,
    instrument,
  });
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  assert.deepEqual(WebAssembly.Module.imports(result.module), []);
  return result;
}

async function benchmark({ workload, options, prepare, warmup, samples }) {
  const rows = variants.map(({ name, optimizationLevel }) => ({
    workload,
    name,
    optimizationLevel,
    buildWarmupMs: [],
    buildMs: [],
    warmupMs: [],
    samplesMs: [],
  }));
  const builds = [];
  const targets = [];
  // Rotate every backend through every position, including the warmups.
  const warmups = quick ? 1 : variants.length;
  for (
    let round = -warmups;
    round < (quick ? 1 : variants.length * 2);
    round++
  ) {
    for (const i of order(round + warmups)) {
      const t = performance.now();
      const program = await build(variants[i], options);
      const elapsed = performance.now() - t;
      const row = rows[i];
      (round < 0 ? row.buildWarmupMs : row.buildMs).push(elapsed);
      if (round === -warmups) {
        builds[i] = program;
        row.bytes = program.wasm.length;
        row.codeBytes = codeSize(program.wasm);
        row.sha256 = fingerprint(program.wasm);
        if (workload === "Rebuild" && i < 2)
          assert(
            (i === 0 ? seed : canonical).equals(program.wasm),
            "Rebuild differs from bootstrap stage",
          );
        targets[i] = prepare(program);
        targets[i].preflight?.();
      } else {
        assert.equal(
          fingerprint(program.wasm),
          row.sha256,
          "Nondeterministic build",
        );
      }
    }
  }
  assert.deepEqual(builds[1].artifact, builds[2].artifact);
  assert.deepEqual(builds[0].artifact, builds[3].artifact);
  for (let n = 0; n < warmup + samples; n++) {
    for (const i of order(n)) {
      const target = targets[i];
      const t = performance.now();
      const result = target.run(n);
      const value = result instanceof Promise ? await result : result;
      const elapsed = performance.now() - t;
      target.check(value, n);
      (n < warmup ? rows[i].warmupMs : rows[i].samplesMs).push(elapsed);
    }
  }
  for (const [i, variant] of variants.entries()) {
    const measured = await build(variant, options, true);
    rows[i].counts = await prepare(measured).counters();
  }
  if (wasmtime && workload === "Rebuild") {
    mkdirSync(out, { recursive: true });
    const modules = builds.map(({ wasm }, index) => {
      const path = join(out, "compiler-" + index + ".wasm");
      writeFileSync(path, wasm);
      return path;
    });
    for (const [key, flags] of [
      ["wasmtime", []],
      ["wasmtimeDefault", ["--heap-mib", "0"]],
    ]) {
      const timings = JSON.parse(
        execFileSync(
          "cargo",
          [
            "run",
            "--locked",
            "--release",
            "--manifest-path",
            "native/Cargo.toml",
            "-p",
            "voyd-runner",
            "--example",
            "selfhost_bench",
            "--",
            ...flags,
            stage,
            String(warmup),
            String(samples),
            ...modules,
          ],
          {
            input: JSON.stringify(request),
            encoding: "utf8",
            stdio: ["pipe", "pipe", "inherit"],
          },
        ),
      );
      assert.equal(timings.length, rows.length);
      for (const [i, timing] of timings.entries()) {
        assert.equal(timing.samplesMs.length, samples);
        rows[i][key] = { ...timing, medianMs: median(timing.samplesMs) };
      }
    }
  }
  // Binaryen must preserve each backend's observations. The guest can
  // avoid snapshots that the seed still takes in the import binder.
  const [seedRelease, guest, guestRelease, seedVoyd] = rows;
  assert.deepEqual(seedRelease.counts, seedVoyd.counts);
  assert.deepEqual(guestRelease.counts, guest.counts);
  if (workload === "Rebuild") {
    const savings = [
      "copiedEntries",
      "fullTableCopies",
      "allocatedBytes",
      "peakLiveBytes",
    ];
    for (const key of Object.keys(seedVoyd.counts)) {
      if (savings.includes(key))
        assert(
          guest.counts[key] < seedVoyd.counts[key],
          key + " did not improve",
        );
      else assert.equal(guest.counts[key], seedVoyd.counts[key], key);
    }
  } else assert.deepEqual(guest.counts, seedVoyd.counts);
  for (const row of rows) {
    row.medianBuildMs = median(row.buildMs);
    row.medianMs = median(row.samplesMs);
    row.relativeToSeed = row.medianMs / rows[0].medianMs;
  }
  report.results.push(...rows);
  console.table(
    rows.map((row) => ({
      workload,
      compiler: row.name,
      bytes: row.bytes,
      code: row.codeBytes,
      buildMs: +row.medianBuildMs.toFixed(2),
      runMs: +row.medianMs.toFixed(3),
      ...(row.wasmtime && {
        wasmtimeMs: +row.wasmtime.medianMs.toFixed(3),
        wasmtimeDefaultMs: +row.wasmtimeDefault.medianMs.toFixed(3),
      }),
      relative: +row.relativeToSeed.toFixed(3),
      copies: row.counts?.fullTableCopies,
    })),
  );
}

// Rotate measurement position so each build runs first equally often.
function order(n) {
  return variants.map((_, i) => (n + i) % variants.length);
}

function codeSize(wasm) {
  const code = wasmSections(wasm).find(({ id }) => id === 10);
  assert(code, "Missing code section");
  return code.payload.length;
}
