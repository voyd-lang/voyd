import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { median } from "../../apps/benchmarks/runner/stats.mjs";

// Use the median of process medians. Keep within-run dispersion so a
// single quiet run cannot make the noise allowance unrealistically small.
export function summarize(report) {
  const metrics = {};
  const { rounds, allocations } = report;
  const count = (name, value) => {
    assert(Number.isSafeInteger(value) && value >= 0, name);
    metrics[name] = { value, kind: "count" };
  };
  const measured = (name, get, kind = "ms") => {
    const series = rounds.map(get);
    for (const samples of series)
      assert(
        samples.length && samples.every((x) => Number.isFinite(x) && x > 0),
        name,
      );
    const value = median(series.map(median));
    const mad = median(series.flat().map((x) => Math.abs(x - value)));
    metrics[name] = { value, mad, kind };
  };
  count("WasmGC constructions", allocations.total);
  count("compiler bytes", rounds[0].compiler.linkedBytes);
  for (const name of [
    "fullTableCopies",
    "copiedEntries",
    "peakLiveBytes",
    "allocatedBytes",
  ])
    count(name, rounds[0].compiler.counts[name]);
  for (const key of ["full", "edit", "postLinkMs"])
    measured(key, (r) => r.compiler[key].samples);
  for (const key of ["peakKiB", "releasePeakKiB"])
    measured(key, (r) => [r.compiler[key]], "KiB");
  for (const key of Object.keys(rounds[0].compiler.phases.samples[0])) {
    if (key !== "validate")
      measured("phase." + key, (r) =>
        r.compiler.phases.samples.map((s) => s[key]),
      );
  }
  if (!report.compilerOnly) {
    for (const [name, artifact] of Object.entries(rounds[0].apps.artifacts))
      count("release." + name + ".bytes", artifact.bytes);
    for (const engine of ["V8", "Wasmtime"]) {
      const get = (r) => r.apps.results[engine];
      measured(engine + ".bytecode", (r) => get(r).bytecode.samples);
      measured(engine + ".ray", (r) => get(r).ray.runsMs);
      measured(engine + ".http.batch", (r) =>
        get(r).http.runs.map((s) => s.elapsedMs),
      );
      measured(engine + ".http.p95", (r) =>
        get(r).http.runs.map((s) => s.p95Ms),
      );
    }
  }
  return metrics;
}

export function compare(reference, candidate, { control = reference } = {}) {
  assert.equal(reference.format, candidate.format);
  if (control !== reference) {
    // Only the syntax of the workload can differ. Do not take thresholds
    // or dispersion estimates from a rerun of the reference producer.
    assert.equal(reference.source, candidate.originalSource);
    assert.equal(reference.format, control.format);
    assert.equal(reference.sourceRevision, control.sourceRevision);
    assert.equal(reference.sourceRevision, candidate.sourceRevision);
    assert.deepEqual(reference.producer, control.producer);
    assert.deepEqual(reference.protocol, control.protocol);
    assert.deepEqual(reference.environment, control.environment);
    assert.deepEqual(
      reference.rounds[0].apps.workload,
      control.rounds[0].apps.workload,
    );
  }
  assert.equal(control.source, candidate.source, "Different compiler input");
  assert.deepEqual(
    reference.protocol,
    candidate.protocol,
    "Different measurement settings",
  );
  if (!candidate.compilerOnly) {
    const [base, head] = [control, candidate].map((r) => r.rounds[0].apps);
    assert.deepEqual(
      base.workload,
      head.workload,
      "Different application inputs",
    );
    for (const [name, app] of Object.entries(base.artifacts)) {
      // One explicit std::number import in the bytecode workload. Pin
      // both inputs so another change still requires a reviewed control.
      const source = head.artifacts[name].source;
      if (
        name === "compiler" &&
        app.source ===
          "24cbd81150a921e7312e8f43464ffddcad72aac8a7b29d70290b94a028e804ea" &&
        source ===
          "1e4da154ef3032b6f64010d440dce13e8115d606ff77960f8f8440a3a3f1e714"
      )
        continue;
      assert.equal(source, app.source, name);
    }
  }
  const matched = isDeepStrictEqual(
    reference.environment,
    candidate.environment,
  );
  const base = summarize({
    ...reference,
    compilerOnly: candidate.compilerOnly,
  });
  const head = summarize(candidate);
  return decisions({ base, head, matched, rounds: candidate.rounds.length });
}

export function decisions({ base, head, matched, rounds }) {
  assert.deepEqual(
    Object.keys(base).sort(),
    Object.keys(head).sort(),
    "Missing measurement",
  );
  return Object.entries(base).map(([name, previous]) => {
    const current = head[name];
    assert.equal(previous.kind, current.kind, name);
    const count = previous.kind === "count";
    for (const item of [previous, current]) {
      assert(Number.isFinite(item.value) && item.value >= 0, name);
      if (!count) assert(Number.isFinite(item.mad) && item.mad >= 0, name);
    }
    const delta = current.value - previous.value;
    const relative = previous.value ? delta / previous.value : null;
    const absolute = count ? 0 : previous.kind === "KiB" ? 8192 : 0.05;
    const margin = Math.max(
      absolute,
      previous.value * (count ? 0.02 : 0.08),
      count ? 0 : 3 * previous.mad,
    );
    let verdict = "pass";
    if (!count && !matched) verdict = "report";
    else if (delta > margin) verdict = !count && rounds < 3 ? "repeat" : "fail";
    return {
      name,
      unit: previous.kind,
      base: previous.value,
      head: current.value,
      delta,
      relative,
      ...(count ? {} : { mad: current.mad }),
      margin,
      verdict,
    };
  });
}
