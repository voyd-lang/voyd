// Run all conditions against one build. A suite has no composite score.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { root } from "../runner/build.mjs";
import { defaults, selfhostTargets } from "./target.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean" },
    rounds: { type: "string" },
    targets: { type: "string" },
    out: { type: "string" },
    seed: { type: "string", default: "73" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help) {
  console.log(
    `npm run bench:server -- [--quick] [--targets ${[...defaults, ...selfhostTargets, "go"].join(",")}] [--rounds 2] [--seed 73] [--out DIR]`,
  );
  process.exit(0);
}
const targets = values.targets ?? [...defaults, "go"].join(",");
const rounds = values.rounds ?? (values.quick ? "1" : "2");
const out = resolve(
  values.out ?? join(root, "out/server", new Date().toISOString()),
);
const conditions = [];
for (const concurrency of [8, 32]) {
  conditions.push(
    { name: "sync-" + concurrency, cases: "sync", concurrency, delay: 0 },
    { name: "loopback-" + concurrency, cases: "mixed", concurrency, delay: 0 },
    { name: "delayed-" + concurrency, cases: "mixed", concurrency, delay: 2 },
  );
}
conditions.push({
  name: "paced-32",
  cases: "mixed",
  concurrency: 32,
  delay: 2,
  rate: 20000,
});

mkdirSync(out, { recursive: true });
const run = (script, args) =>
  execFileSync(process.execPath, [join(root, script), ...args], {
    stdio: "inherit",
  });
const manifest = {
  platform: process.platform,
  topology: "single-host loopback, HTTP/1.1 keep-alive",
  rust: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
  targets,
  rounds: Number(rounds),
  quick: !!values.quick,
  seed: Number(values.seed),
  conditions,
};
writeFileSync(
  join(out, "suite.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  "Single-host HTTP/1.1 on loopback. Four client workers. No TLS or database.",
);
console.log(
  "sync replaces file and remote lookups. delayed adds 2 ms per upstream call.",
);
console.log(
  "paced includes client queueing. Compare latency at the offered rate.",
);
console.log(
  "Targets:",
  targets,
  "rounds:",
  rounds,
  "seed:",
  values.seed,
  "output:",
  out,
);
if (values.quick) console.log("SMOKE CHECK ONLY. Do not compare performance.");
if (Number(rounds) % 2)
  console.log("Unpaired target order. Use even rounds for comparisons.");
for (const [i, condition] of conditions.entries()) {
  const { name, cases, concurrency, delay, rate } = condition;
  const dir = join(out, name);
  const action = i === 0 ? "native" : "requests";
  console.log("\n", name, rate ? rate + " offered req/s" : "closed loop");
  run("wasmtime/run.mjs", [
    action,
    "--out",
    dir,
    "--targets",
    targets,
    "--rounds",
    rounds,
    "--cases",
    cases,
    "--concurrency",
    String(concurrency),
    "--upstream-ms",
    String(delay),
    "--seed",
    values.seed,
    ...(rate ? ["--rate", String(rate)] : []),
    ...(values.quick ? ["--quick"] : []),
  ]);
}
run("native/report.mjs", ["--suite", out, "--out", out]);
