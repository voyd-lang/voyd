// Convert complete, verified server runs into per-process and per-batch
// tables. Point at the saved JSON files to reproduce the published medians.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { expectedReads, preflight } from "../requests/cases.mjs";
import { median } from "../runner/stats.mjs";
import { goSchedulers } from "../runner/build.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" } },
});
if (!positionals.length)
  throw Error(
    "Pass one or more native.json or requests.json files and optionally --out <dir>",
  );
const processes = [];
const batches = [];
const experiments = new Set();

for (const file of positionals) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const experiment = basename(dirname(file));
  assert(!experiments.has(experiment), "Give each run a unique directory name");
  experiments.add(experiment);
  assert(["native", "requests"].includes(data.action));
  const names = data.options.targets?.split(",") ?? [
    ...new Set(data.results.map((row) => row.name)),
  ];
  assert(names.length > 0, "Missing targets in " + file);
  const cases = (data.options.cases ?? "mixed").split(",");
  const expected = new Set();
  for (let r = 0; r < data.rounds; r++)
    for (const name of names)
      for (const test of cases) expected.add([r, name, test].join("/"));

  for (const row of data.results) {
    const { round, name, workload, profile, audit, warmup, runs } = row;
    assert(
      expected.delete([round, name, workload].join("/")),
      "Unexpected process in " + file,
    );
    const timed = profile.samples * profile.requests;
    const count = timed + profile.warmup;
    assert.equal(runs.length, profile.samples);
    assert.equal(
      audit.checked,
      count + preflight(workload, profile.jsonFormat).length,
    );
    assert.deepEqual(audit.reads, expectedReads(workload, count));
    if (goSchedulers.has(name)) {
      assert(audit.metrics.gomaxprocs >= 1);
      if (goSchedulers.get(name))
        assert.equal(audit.metrics.gomaxprocs, goSchedulers.get(name));
    }
    assert.equal(
      row.requestsPerSecond,
      median(runs.map((r) => r.requestsPerSecond)),
    );
    assert.equal(row.p95Ms, median(runs.map((r) => r.p95Ms)));
    const id = { experiment, round, workload, name };
    processes.push({
      ...id,
      revision: data.revision,
      date: data.date,
      clients: profile.clients,
      concurrency: profile.concurrency,
      format: profile.jsonFormat,
      upstream_ms: profile.upstreamMs,
      ready_ms: row.readyMs?.toFixed(4),
      warmup: profile.warmup,
      timed,
      checked: audit.checked,
      memory: audit.reads.memory,
      file: audit.reads.file,
      remote: audit.reads.remote,
      rps: row.requestsPerSecond.toFixed(4),
      p95_us: (row.p95Ms * 1000).toFixed(3),
      p99_us: (median(runs.map((r) => r.p99Ms)) * 1000).toFixed(3),
      cpu_us: audit.cpuUs,
      peak_kib: audit.peakKiB,
      v8_allocated_bytes: audit.allocated,
      wasm_gc_capacity: audit.metrics?.heapCapacity,
      decoded: audit.metrics?.decoded,
      fallback: audit.metrics?.fallback,
      go_version: audit.metrics?.go,
      gomaxprocs: audit.metrics?.gomaxprocs,
    });
    for (const [i, s] of [warmup, ...runs].entries()) {
      batches.push({
        ...id,
        batch: i || "warmup",
        elapsed_ms: s.elapsedMs.toFixed(6),
        rps: s.requestsPerSecond.toFixed(4),
        p50_us: (s.p50Ms * 1000).toFixed(3),
        p95_us: (s.p95Ms * 1000).toFixed(3),
        p99_us: (s.p99Ms * 1000).toFixed(3),
      });
    }
  }
  assert.equal(expected.size, 0, "Incomplete run in " + file);
}
const groups = Object.groupBy(processes, (r) =>
  [r.experiment, r.workload, r.name].join("/"),
);
console.table(
  Object.entries(groups).map(([id, rows]) => {
    const mid = (f, places = 0) => +median(rows.map(f)).toFixed(places);
    return {
      id,
      runs: rows.length,
      rps: mid((r) => +r.rps),
      p95_us: mid((r) => +r.p95_us),
      p99_us: mid((r) => +r.p99_us),
      cpu_us_per_request: mid((r) => r.cpu_us / r.timed, 2),
      peak_MiB: mid((r) => r.peak_kib / 1024, 2),
      ready_ms: rows[0].ready_ms ? mid((r) => +r.ready_ms, 2) : undefined,
    };
  }),
);

function csv(rows) {
  const columns = Object.keys(rows[0]).filter(
    (key) =>
      !["go_version", "gomaxprocs"].includes(key) ||
      rows.some((row) => row[key] !== undefined),
  );
  const safe = (v) => String(v ?? "").replaceAll('"', '""');
  const line = (cells) =>
    cells
      .map(safe)
      .map((v) => (/[",\n\r]/.test(v) ? '"' + v + '"' : v))
      .join(",");
  return (
    [
      line(columns),
      ...rows.map((row) => line(columns.map((key) => row[key]))),
    ].join("\n") + "\n"
  );
}
if (values.out) {
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "native-http.csv"), csv(processes));
  writeFileSync(join(values.out, "native-batches.csv"), csv(batches));
}
