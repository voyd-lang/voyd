import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build, root, revision } from "../runner/build.mjs";
import { median } from "../runner/stats.mjs";
import { prepare } from "./build.mjs";
import { compileTimes, loadBuild } from "./stages.mjs";
import { generate } from "./corpus.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean" },
    java: { type: "boolean" },
    steady: { type: "boolean" },
    compare: { type: "string" },
    "all-sizes": { type: "boolean" },
    profile: { type: "boolean" },
    rounds: { type: "string" },
    through: { type: "string" },
    out: { type: "string" },
  },
});
const { quick, profile, steady } = values;
if (quick && steady) throw Error("Choose either --quick or --steady");
const stages = ["lex", "parse", "compile", "full"];
const endpoint = stages.indexOf(values.through ?? "full") + 1;
if (!endpoint) throw Error("Expected --through " + stages.join(", "));
const versions = values.compare?.split(",");
if (versions && new Set(versions).size !== versions.length)
  throw Error("Expected distinct compiler stages");
const rounds = Number(values.rounds ?? (quick ? 1 : (versions?.length ?? 4)));
if (!Number.isSafeInteger(rounds) || rounds < 1)
  throw Error("Expected positive --rounds");
const mode = versions
  ? "stages"
  : quick
    ? "quick"
    : profile
      ? "profile"
      : "full";
const folder = [
  values.through ? "through-" + values.through : mode,
  values.java && "java",
  steady && "steady",
]
  .filter(Boolean)
  .join("-");
const out = resolve(values.out ?? join(root, "out/selfhost", folder));
mkdirSync(out, { recursive: true });
const seeds = [73, 197];
const cases = (
  quick ? [16] : versions && !values["all-sizes"] ? [1024] : [256, 512, 1024]
).map((groups) => ({
  bindings: groups * 4,
  inputs: seeds.map((seed) => generate(groups, seed)),
}));
const warmups = quick ? 2 : steady ? 512 : 24;
const samples = quick ? 4 : steady ? 512 : 32;
const java = values.java ? build("java", "selfhost") : undefined;
const guests = new Set(["v8", "jit", "native"]);
const targets = ["javascript", ...guests, "rust"];
if (java) targets.push("java");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const { builds, counters } = versions
  ? {
      builds: Object.fromEntries(
        versions.map((name) => [name, loadBuild(name)]),
      ),
    }
  : await prepare(profile);
const meta = {
  date: new Date().toISOString(),
  revision: revision(),
  sourceSha256: versions
    ? undefined
    : sha256(readFileSync(join(import.meta.dirname, "compiler.voyd"))),
  cpu: cpus()[0]?.model,
  os: release(),
  arch: process.arch,
  node: process.version,
  v8: process.versions.v8,
  java: java?.version,
  rust: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
  wasmtime: readFileSync(join(root, "native/Cargo.lock"), "utf8").match(
    /name = "wasmtime"\nversion = "([^"]+)"/,
  )[1],
  rounds,
  through: values.through,
  warmups,
  samples,
  seeds,
  wasm: Object.fromEntries(
    Object.entries(builds).map(
      ([name, { wasm, revision, metrics, source, backend }]) => [
        name,
        {
          bytes: wasm.length,
          backend,
          sha256: sha256(wasm),
          sourceSha256: source && sha256(source),
          revision,
          metrics,
        },
      ],
    ),
  ),
  cases: cases.map(({ bindings, inputs }) => ({
    bindings,
    inputs: inputs.map(({ source, expected }) => ({
      bytes: source.length,
      sha256: sha256(source),
      expected,
    })),
  })),
};
const rows = [];
function measure({ variant, target, work, round, stage, cpu, trace }) {
  const { bindings, inputs } = work;
  const preflight = inputs.flatMap((_, index) =>
    [4, 1, 2, 3].map((stage) => [index, stage]),
  );
  const schedule = [
    ...preflight,
    ...Array.from({ length: warmups + samples }, (_, i) => [
      i % inputs.length,
      stage,
    ]),
  ];
  const sources = inputs.map((item) => item.source);
  // Pass the generated ASCII modules directly to the JDK without a JSON
  // dependency. All targets use the same schedule and verified output.
  const [cmd, ...args] =
    target === "java"
      ? [java.command, ...java.args, ...schedule.flat().map(String)]
      : builds[variant].commands[target];
  const input =
    target === "java"
      ? sources.join("\0")
      : JSON.stringify({
          sources,
          schedule,
          cpu,
          traceFrom: trace ? preflight.length + warmups : undefined,
        });
  const data = JSON.parse(execFileSync(cmd, args, { input, encoding: "utf8" }));
  if (data.samples.length !== schedule.length) throw Error("Incomplete run");
  const times = data.samples.map(([ms, value], i) => {
    const [index, step] = schedule[i];
    const expected = inputs[index].expected[step - 1];
    if (value !== expected || !Number.isFinite(ms) || ms <= 0)
      throw Error(
        `${target} ${variant}, ${bindings} bindings, input ${index}, stage ${step}: expected ${expected}, got ${value} in ${ms} ms`,
      );
    return ms;
  });
  if (cpu || trace) {
    if (!data.profile?.calls || (!quick && trace && !data.profile.collections))
      throw Error("Missing " + target + " profile");
    return data.profile;
  }
  const measured = times.slice(-samples);
  const row = {
    variant,
    target,
    bindings,
    round,
    stage: stages[stage - 1],
    setupMs: data.setupMs,
    firstMs: times[0],
    medianMs: median(measured),
    times: times.slice(preflight.length),
  };
  rows.push(row);
  console.log(
    variant,
    target,
    bindings,
    "round",
    round,
    row.stage,
    row.medianMs.toFixed(3),
    "ms",
  );
}

const names = versions ?? ["baseline"];
// A targeted endpoint run reuses the saved builds and times only the guest.
if (versions && values.through === undefined) meta.compile = [];
for (let round = 1; round <= rounds; round++) {
  // Balance position and (for even stage counts) the preceding build.
  // Offsets 0, 1, -1, 2, -2, ... rotate one place each round.
  const variants = names.map((_, i) => {
    const delta = i % 2 ? (i + 1) / 2 : -i / 2;
    return names[(round - 1 + delta + names.length) % names.length];
  });
  if (meta.compile)
    for (const variant of variants) {
      const timing = compileTimes(variant, quick);
      meta.compile.push({ variant, round, ...timing });
      console.log(variant, "compile", round, timing.medianMs.toFixed(3), "ms");
    }
  const order = round % 2 ? targets : targets.toReversed();
  for (const work of cases)
    for (const target of order)
      for (const variant of guests.has(target) ? variants : [names[0]])
        measure({ variant, target, work, round, stage: endpoint });
}

if (profile && !versions) {
  const work = cases.at(-1);
  for (let round = 1; round <= rounds; round++) {
    for (const target of round % 2 ? targets : targets.toReversed()) {
      for (const stage of [1, 2, 3, 4])
        if (stage !== endpoint)
          measure({ variant: "baseline", target, work, round, stage });
      if (guests.has(target)) {
        measure({ variant: "table", target, work, round, stage: 4 });
        for (const size of cases)
          measure({ variant: "combined", target, work: size, round, stage: 4 });
      }
    }
  }
  meta.counters = await counters(cases);
}
if (profile) {
  const work = cases.at(-1);
  meta.profiles = {};
  meta.collections = {};
  for (const variant of Object.keys(builds)) {
    const cpu = {
      durationMs: quick ? 200 : 3000,
      file: join(out, variant + ".cpuprofile"),
      expected: work.inputs.map((item) => item.expected[3]),
    };
    meta.profiles[variant] = measure({
      variant,
      target: "v8",
      work,
      stage: 4,
      cpu,
    });
    meta.collections[variant] = {};
    for (const target of ["jit", "native"]) {
      meta.collections[variant][target] = measure({
        variant,
        target,
        work,
        stage: 4,
        trace: true,
      });
    }
  }
}
const groups = Map.groupBy(rows, (r) =>
  [r.variant, r.bindings, r.stage].join("/"),
);
const summary = Array.from(groups.values(), (group) => {
  const { variant, bindings, stage } = group[0];
  const item = { variant, bindings, stage };
  for (const [target, runs] of Map.groupBy(group, (r) => r.target)) {
    item[target] = Number(median(runs.map((r) => r.medianMs)).toFixed(4));
  }
  return item;
});
if (versions) {
  summary.sort(
    (a, b) => versions.indexOf(a.variant) - versions.indexOf(b.variant),
  );
}
if (meta.compile) {
  for (const item of summary) {
    const runs = meta.compile.filter((r) => r.variant === item.variant);
    item.sdkFirstMs = Number(median(runs.map((r) => r.firstMs)).toFixed(4));
    item.sdkWarmMs = Number(median(runs.map((r) => r.medianMs)).toFixed(4));
    item.precompileMs = Number(
      median(runs.map((r) => r.aot.medianMs)).toFixed(4),
    );
  }
}
console.table(summary);
const columns = [
  "variant",
  "target",
  "bindings",
  "round",
  "stage",
  "setupMs",
  "firstMs",
  "medianMs",
];
const csv = [
  [
    ...columns,
    ...Array.from({ length: warmups }, (_, i) => "warm" + i),
    ...Array.from({ length: samples }, (_, i) => "ms" + i),
  ],
  ...rows.map((row) => [
    ...columns.map((key) => row[key]),
    ...row.times.map((n) => n.toFixed(6)),
  ]),
];
writeFileSync(
  join(out, "samples.csv"),
  csv.map((row) => row.join(",")).join("\n") + "\n",
);
writeFileSync(
  join(out, "results.json"),
  JSON.stringify({ ...meta, summary }, null, 2) + "\n",
);
console.log("Verified results saved in", out);
