// Convert complete, verified server runs into per-process and per-batch
// tables. Point at the saved JSON files to reproduce the published medians.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { expectedReads, preflight, routeSelector } from "../requests/cases.mjs";
import { median } from "../runner/stats.mjs";
import { goSchedulers } from "../runner/build.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, suite: { type: "string" } },
});
const suite =
  values.suite &&
  JSON.parse(readFileSync(join(values.suite, "suite.json"), "utf8"));
if (suite) {
  assert(!positionals.length, "Use --suite alone or name individual files");
  suite.conditions.forEach(({ name }, i) =>
    positionals.push(
      join(values.suite, name, i === 0 ? "native.json" : "requests.json"),
    ),
  );
}
if (!positionals.length)
  throw Error(
    "Pass one or more native.json or requests.json files and optionally --out <dir>",
  );
const processes = [];
const batches = [];
const routes = [];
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
  const profile = data.results[0]?.profile;
  assert(profile && data.rounds > 0, "Empty benchmark " + file);
  if (suite) {
    const condition = suite.conditions.find((item) => item.name === experiment);
    assert.equal(suite.targets, data.options.targets);
    assert.equal(suite.rounds, data.rounds);
    assert.equal(suite.quick, data.quick);
    assert.equal(data.options.cases, condition.cases);
    assert.equal(profile.seed, suite.seed);
    assert.equal(profile.concurrency, condition.concurrency);
    assert.equal(profile.rate, condition.rate);
    assert.equal(profile.upstreamMs, condition.delay);
    assert.deepEqual(
      data.results.map(({ name }) => name),
      Array.from({ length: data.rounds }, (_, r) =>
        r % 2 ? names.toReversed() : names,
      ).flat(),
      "Unexpected target order",
    );
  }
  if (data.quick) console.log("Smoke checks only:", experiment);
  if (data.rounds % 2) console.log("Unpaired target order:", experiment);
  console.log(
    experiment,
    data.cpu,
    data.os,
    data.arch,
    data.node,
    data.revision,
    profile.concurrency,
    "connections",
    profile.upstreamMs,
    "ms upstream delay",
    profile.rate ? profile.rate + " offered req/s" : "closed loop",
    data.results[0].aggregation ?? "legacy median of batches",
  );
  for (let r = 0; r < data.rounds; r++)
    for (const name of names)
      for (const test of cases) expected.add([r, name, test].join("/"));

  for (const row of data.results) {
    const { round, name, workload, profile, audit, warmup, runs } = row;
    assert(
      expected.delete([round, name, workload].join("/")),
      "Unexpected process in " + file,
    );
    assert.deepEqual(
      row.profile,
      data.results[0].profile,
      "Inconsistent load within " + file,
    );
    assert.equal(row.aggregation, data.results[0].aggregation);
    const timed = profile.samples * profile.requests;
    const count = timed + profile.warmup;
    assert.equal(runs.length, profile.samples);
    assert.equal(
      audit.checked,
      count + preflight(workload, profile.jsonFormat).length,
    );
    assert.deepEqual(audit.reads, expectedReads(workload, count, profile.seed));
    if (goSchedulers.has(name)) {
      assert(audit.metrics.gomaxprocs >= 1);
      if (goSchedulers.get(name))
        assert.equal(audit.metrics.gomaxprocs, goSchedulers.get(name));
    }
    const id = { experiment, round, workload, name };
    if (row.aggregation === "pooled") {
      validateRun(row);
      for (const [route, stats] of Object.entries(row.routes)) {
        routes.push({ ...id, route, timed: stats.count, ...latency(stats) });
      }
    } else {
      // Preserve verification of earlier reports without mixing definitions.
      assert.equal(row.aggregation, undefined);
      assert.equal(
        row.requestsPerSecond,
        median(runs.map((r) => r.requestsPerSecond)),
      );
      assert.equal(row.p95Ms, median(runs.map((r) => r.p95Ms)));
    }
    processes.push({
      ...id,
      revision: data.revision,
      date: data.date,
      quick: data.quick,
      aggregation: row.aggregation ?? "median-of-batches",
      seed: profile.seed,
      offered_rps: profile.rate,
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
      rps: row.requestsPerSecond,
      ...latency(row),
      p99_us: us(row.p99Ms ?? median(runs.map((r) => r.p99Ms))),
      user_us: audit.userUs,
      system_us: audit.systemUs,
      voluntary_switches: audit.voluntarySwitches,
      involuntary_switches: audit.involuntarySwitches,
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
        count: s.count ?? (i ? profile.requests : profile.warmup),
        ...latency(s),
      });
    }
  }
  assert.equal(expected.size, 0, "Incomplete run in " + file);
}
const groups = Object.groupBy(processes, (r) =>
  [r.experiment, r.workload, r.name].join("/"),
);
const summary = Object.entries(groups).map(([id, rows]) => {
  const mid = (f, places = 0) => {
    const values = rows.map(f);
    return values.every(Number.isFinite)
      ? +median(values).toFixed(places)
      : undefined;
  };
  const rates = rows.map((r) => +r.rps);
  return {
    id,
    aggregation: rows[0].aggregation,
    quick: rows[0].quick,
    connections: rows[0].concurrency,
    upstream_ms: rows[0].upstream_ms,
    offered_rps: rows[0].offered_rps,
    runs: rows.length,
    checked: rows.reduce((n, r) => n + r.checked, 0),
    rps: mid((r) => +r.rps),
    min_rps: Math.round(Math.min(...rates)),
    max_rps: Math.round(Math.max(...rates)),
    p50_us: mid((r) => +r.p50_us),
    p95_us: mid((r) => +r.p95_us),
    p99_us: mid((r) => +r.p99_us),
    lag_p95_us: mid((r) => +r.lag_p95_us),
    after_dispatch_p95_us: mid((r) => +r.after_dispatch_p95_us),
    cpu_us_per_request: mid((r) => r.cpu_us / r.timed, 2),
    user_us_per_request: mid((r) => r.user_us / r.timed, 2),
    system_us_per_request: mid((r) => r.system_us / r.timed, 2),
    voluntary_per_1k: mid((r) => (1000 * r.voluntary_switches) / r.timed, 1),
    involuntary_per_1k: mid(
      (r) => (1000 * r.involuntary_switches) / r.timed,
      1,
    ),
    peak_MiB: mid((r) => r.peak_kib / 1024, 2),
    ready_ms: mid((r) => +r.ready_ms, 2),
  };
});
console.log(
  "Process medians. Range spans all processes. Latency in microseconds.",
);
console.table(summary, [
  "id",
  "runs",
  "rps",
  "min_rps",
  "max_rps",
  "p95_us",
  "p99_us",
  "lag_p95_us",
  "cpu_us_per_request",
  "peak_MiB",
]);

function us(ms) {
  return ms === undefined ? undefined : (ms * 1000).toFixed(3);
}
function latency(s) {
  return {
    p50_us: us(s.p50Ms),
    p95_us: us(s.p95Ms),
    p99_us: us(s.p99Ms),
    max_us: us(s.maxMs),
    lag_p95_us: us(s.dispatchLag?.p95Ms),
    after_dispatch_p95_us: us(s.afterDispatch?.p95Ms),
  };
}

function validateRun(row) {
  const { profile, audit, runs, warmup } = row;
  const timed = profile.samples * profile.requests;
  const check = (stats, count) => {
    assert.equal(stats.count, count);
    const { p50Ms, p95Ms, p99Ms, maxMs } = stats;
    assert(
      0 <= p50Ms &&
        p50Ms <= p95Ms &&
        p95Ms <= p99Ms &&
        p99Ms <= maxMs &&
        Number.isFinite(maxMs),
      "Invalid percentiles",
    );
  };
  const verifyTiming = (s, count) => {
    check(s, count);
    assert(Number.isFinite(s.elapsedMs) && s.elapsedMs > 0);
    assert.equal(s.requestsPerSecond, (count * 1000) / s.elapsedMs);
    if (profile.rate) {
      check(s.dispatchLag, count);
      check(s.afterDispatch, count);
      assert(s.elapsedMs >= ((count - 1) * 1000) / profile.rate);
    }
  };
  verifyTiming(warmup, profile.warmup);
  for (const r of runs) verifyTiming(r, profile.requests);
  verifyTiming(row, timed);
  assert.equal(
    row.elapsedMs,
    runs.reduce((total, r) => total + r.elapsedMs, 0),
  );
  const counts = {};
  const select = routeSelector(row.workload, profile.seed);
  for (let i = 0; i < timed; i++) {
    const key = select(i + profile.warmup);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  assert.deepEqual(Object.keys(row.routes).sort(), Object.keys(counts).sort());
  for (const [key, n] of Object.entries(counts)) check(row.routes[key], n);
  if (audit.userUs !== undefined || suite) {
    for (const key of [
      "userUs",
      "systemUs",
      "voluntarySwitches",
      "involuntarySwitches",
    ]) {
      assert(
        Number.isSafeInteger(audit[key]) && audit[key] >= 0,
        "Missing or invalid counter " + key,
      );
    }
    assert.equal(audit.cpuUs, audit.userUs + audit.systemUs);
  }
}

function csv(rows) {
  const columns = Object.keys(rows[0]).filter((key) =>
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
  writeFileSync(join(values.out, "native-summary.csv"), csv(summary));
  if (routes.length)
    writeFileSync(join(values.out, "native-routes.csv"), csv(routes));
  writeFileSync(join(values.out, "native-http.csv"), csv(processes));
  writeFileSync(join(values.out, "native-batches.csv"), csv(batches));
}
