// Exercise prepared web callbacks, including a suspended request and arrays
// of typed records. Use the production hosts and the independent HTTP oracle.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { linkRequests, nativeTarget } from "../native/target.mjs";
import { withAccounts } from "../requests/run.mjs";
import { build, revision, root } from "../runner/build.mjs";
import { fullServerProfile, server } from "../runner/server.mjs";
import { median } from "../runner/stats.mjs";
import { compilerFor } from "./build.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean" },
    rounds: { type: "string" },
    out: { type: "string" },
    matrix: { type: "boolean" },
  },
});
const rounds = Number(values.rounds ?? (values.quick ? 1 : 6));
assert(Number.isSafeInteger(rounds) && rounds > 0, "Expected positive rounds");
const profile = {
  ...fullServerProfile,
  workload: "mixed",
  seed: 73,
  upstreamMs: 0,
  jsonFormat: "compact",
  ...(values.quick && { warmup: 200, requests: 500, samples: 2 }),
};
const out = resolve(values.out ?? join(root, "out/selfhost-parity"));
const folder = (name) => join(root, "build/selfhost-requests", name);
const entryPath = join(root, "voyd/requests.voyd");
const source = readFileSync(entryPath, "utf8");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const engines = values.matrix
  ? ["node-wasm", "native", "native-jit"]
  : ["node-wasm", "native"];
const backends = values.matrix
  ? ["seed", "release", "seed-voyd", "voyd"]
  : ["seed", "voyd", "release"];
const builds = {};
build("voyd");
for (const backend of backends) {
  const compile = await compilerFor(backend);
  const result = await compile({ entryPath, source });
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  const handlers = Object.values(result.artifact.functions);
  const entries = {
    scalar: handlers.filter((f) => f.callback?.scalar).length,
    request: handlers.filter((f) => f.request).length,
    writers: handlers.reduce(
      (n, f) => n + (f.request?.writers?.length ?? 0),
      0,
    ),
  };
  assert(
    entries.scalar && entries.request && entries.writers,
    "Expected typed HTTP request adapters",
  );
  if (builds.seed) assert.deepEqual(entries, builds.seed.entries);
  builds[backend] = {
    bytes: result.wasm.length,
    sha256: hash(result.wasm),
    entries,
  };
  linkRequests(engines, result.wasm, folder(backend));
}

mkdirSync(out, { recursive: true });
const results = [];
await withAccounts(
  { out, concurrency: profile.concurrency },
  async (service) => {
    for (let round = 0; round < rounds; round++) {
      const order = backends.map(
        (_, i) => backends[(round + i) % backends.length],
      );
      // Alternate direction to balance execution order.
      if (round % 2) order.reverse();
      for (const engine of round % 2 ? engines.toReversed() : engines) {
        for (const backend of order) {
          const target = nativeTarget(engine, service, folder(backend));
          const run = await server(target, profile);
          const { audit, requestsPerSecond, p95Ms, p99Ms, count } = run;
          assert.equal(count, profile.requests * profile.samples);
          results.push({
            round,
            engine,
            backend,
            checked: audit.checked,
            reads: audit.reads,
            batches: run.runs,
            requestsPerSecond,
            p95Ms,
            p99Ms,
          });
          console.log(
            round,
            engine,
            backend,
            Math.round(requestsPerSecond),
            "req/s",
            audit.checked,
            "verified",
          );
        }
      }
    }
  },
);
const summary = [];
for (const engine of engines)
  for (const backend of backends) {
    const rows = results.filter(
      (r) => r.engine === engine && r.backend === backend,
    );
    const mid = (key) => median(rows.map((r) => r[key]));
    summary.push({
      engine,
      backend,
      requestsPerSecond: Math.round(mid("requestsPerSecond")),
      p95Ms: mid("p95Ms"),
      p99Ms: mid("p99Ms"),
    });
  }
const report = {
  date: new Date().toISOString(),
  revision: revision(),
  node: process.version,
  source: hash(source),
  rounds,
  profile,
  builds,
  summary,
  results,
};
writeFileSync(
  join(out, values.quick ? "requests-quick.json" : "requests.json"),
  JSON.stringify(report, null, 2) + "\n",
);
console.table(summary);
