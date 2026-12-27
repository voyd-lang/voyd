import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cpus, release } from "node:os";
import { parseArgs } from "node:util";
import { compiler, prepare } from "./build.mjs";
import { frames, kernels, memory } from "./engines.mjs";
import { root, revision } from "../runner/build.mjs";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    quick: { type: "boolean" },
    steady: { type: "boolean" },
    rounds: { type: "string" },
    rate: { type: "string" },
    seed: { type: "string" },
    concurrency: { type: "string" },
    out: { type: "string" },
    cases: { type: "string" },
    targets: { type: "string" },
    "json-format": { type: "string" },
    "upstream-ms": { type: "string" },
  },
});
const [action] = positionals;
if (
  (values.rate !== undefined || values.seed !== undefined) &&
  !["native", "requests"].includes(action)
)
  throw Error("Use --rate and --seed with native or requests");
const quick = values.quick ?? false;
if (values.steady && (quick || !["requests", "native"].includes(action)))
  throw Error("Use --steady with native or requests, without --quick");
const rounds = Number(values.rounds ?? (quick ? 1 : 2));
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error("invalid rounds");
const out = resolve(
  values.out ??
    join(
      root,
      "out/wasmtime",
      quick ? "quick" : values.steady ? "steady" : "full",
    ),
);
mkdirSync(out, { recursive: true });
const meta = {
  date: new Date().toISOString(),
  revision: revision(),
  cpu: cpus()[0].model,
  os: release(),
  arch: process.arch,
  node: process.version,
  v8: process.versions.v8,
  quick,
  rounds,
  action,
  compiler,
  options: values,
};
const save = (results) =>
  writeFileSync(
    join(out, action + ".json"),
    JSON.stringify({ ...meta, results }, null, 2) + "\n",
  );
const options = { quick, rounds, out, save, values };
if (action === "build") await prepare();
else if (action === "verify") await (await import("./verify.mjs")).verify();
else if (action === "kernels") kernels(options);
else if (action === "memory") memory(options);
else if (action === "ray") frames(options);
else if (action === "native") {
  const { prepareNative, defaults } = await import("../native/target.mjs");
  values.targets ??= defaults.join(",");
  await prepareNative(values.targets.split(","));
  await (await import("./requests.mjs")).compare(options);
} else if (action === "requests")
  await (await import("./requests.mjs")).compare(options);
else throw Error("Use build, verify, kernels, memory, ray, native or requests");
