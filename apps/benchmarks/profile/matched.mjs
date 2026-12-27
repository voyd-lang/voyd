import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build, revision, root } from "../runner/build.mjs";
import { voydTargets } from "../runner/compiler.mjs";
import { fullServerProfile as profile, server } from "../runner/server.mjs";
import { median } from "../runner/stats.mjs";

const { values } = parseArgs({
  options: {
    parity: { type: "boolean" },
    routes: { type: "boolean" },
    baseline: { type: "string" },
    rounds: { type: "string" },
    out: { type: "string" },
  },
});
const { parity, routes, baseline } = values;
if (parity && routes) throw Error("Select --parity or --routes");
if (baseline && !parity) throw Error("--baseline requires --parity");
const rounds = Number(values.rounds ?? (parity ? 3 : 1));
if (!Number.isSafeInteger(rounds) || rounds < 1)
  throw Error("--rounds expects a positive integer");
const mode = parity ? "parity" : routes ? "routes" : "matched";
const names = {
  parity: ["voyd", "scalar", "javascript"],
  matched: ["javascript", "objects", "scalar", "scalar-packed", "integers"],
  routes: [
    "javascript",
    "objects",
    "scalar",
    "scalar-fast",
    "objects-fast",
    "scalar-packed-fast",
    "integers-fast",
  ],
}[mode].flatMap((name) =>
  name === "voyd" || name.startsWith("scalar")
    ? [name, name + "-selfhost"]
    : [name],
);

const stock = new Map(
  ["javascript", ...(parity ? voydTargets : ["voyd"])].map((name) => [
    name,
    build(name),
  ]),
);
if (baseline) {
  // The earlier checkout must have its own built SDK. Keep sources, Node,
  // workload and clients identical, changing only the implementation.
  const previous = resolve(baseline, "apps/benchmarks");
  for (const file of ["voyd/server.voyd", "voyd/main.mjs", "profile/node.mjs"])
    assert.deepEqual(
      readFileSync(join(previous, file)),
      readFileSync(join(root, file)),
      "Mismatched baseline " + file,
    );
  // Keep the original prototype fixed as well as rerunning the identical
  // adapter with the latest compiler. Compiler improvements affect both.
  names.unshift("baseline", "baseline-scalar");
  stock.set("baseline", {
    name: "baseline",
    command: process.execPath,
    args: [join(previous, "voyd/main.mjs")],
  });
  stock.set("baseline-scalar", {
    name: "baseline-scalar",
    command: process.execPath,
    args: [join(previous, "profile/node.mjs"), "scalar"],
  });
}
const results = [];
const orders = { forward: names, reverse: names.toReversed() };
for (let round = 1; round <= rounds; round++) {
  for (const [order, sequence] of Object.entries(orders)) {
    for (const name of sequence) {
      const target = stock.get(name) ?? {
        name,
        command: process.execPath,
        args: ["profile/node.mjs", name],
      };
      const result = await server(target, profile);
      console.log(
        round,
        order,
        name,
        Math.round(result.requestsPerSecond),
        result.p95Ms.toFixed(3),
      );
      results.push({ round, order, name, ...result });
    }
  }
}

const summary = Object.keys(orders).flatMap((order) =>
  names.map((name) => {
    const rows = results.filter((r) => r.name === name && r.order === order);
    const requestsPerSecond = median(rows.map((r) => r.requestsPerSecond));
    const p95Ms = median(rows.map((r) => r.p95Ms));
    return { order, name, requestsPerSecond, p95Ms };
  }),
);
console.table(summary);
const report = {
  revision: revision(),
  baseline: baseline ? revision(baseline) : undefined,
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0]?.model,
  profile,
  rounds,
  summary,
  results,
};
const out = resolve(values.out ?? join(root, "out/profile"));
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, mode + ".json"),
  JSON.stringify(report, null, 2) + "\n",
);
