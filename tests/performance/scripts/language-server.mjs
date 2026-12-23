import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  Workspace,
  analyzeProject,
  hoverAtPosition,
  toFileUri,
} from "@voyd-lang/language-server";

const count = positiveInteger("VOYD_LS_PERF_LEAF_COUNT", 500);
const runs = positiveInteger("VOYD_LS_PERF_EDIT_RUNS", 5);
const functionsPerLeaf = positiveInteger("VOYD_LS_PERF_FUNCTIONS", 1);
const root = mkdtempSync(join(tmpdir(), "voyd-editor-bench-")).replaceAll(
  "\\",
  "/",
);
try {
  const modules = Array.from({ length: count }, (_, i) => "leaf_" + i);
  const source = [
    ...modules.map((name) => "use src::" + name + "::" + name),
    "pub fn main() -> i32",
    ...modules.map((name) => "  " + name + "()"),
  ].join("\n");
  const entryPath = root + "/src/main.voyd";
  const uri = toFileUri(entryPath);
  const file = (name) => root + "/src/" + name + ".voyd";
  const openDocuments = new Map([[entryPath, source]]);
  modules.forEach((name) => openDocuments.set(file(name), leaf(name, 0)));
  const workspace = new Workspace();
  openDocuments.forEach((text, modulePath) =>
    workspace.update(toFileUri(modulePath), text),
  );
  const initial = timed(() => workspace.project(uri));
  assert.deepEqual(initial.value.diagnostics, []);
  const cached = [];
  const fresh = [];
  const lookup = [];
  for (let i = 0; i < runs; i++) {
    const name = modules[i % modules.length];
    const code = leaf(name, i + 1);
    openDocuments.set(file(name), code);
    workspace.update(toFileUri(file(name)), code);
    const edit = timed(() => workspace.project(uri));
    const clean = timed(() => analyzeProject({ entryPath, openDocuments }));
    assert.deepEqual(edit.value.diagnostics, []);
    assert.deepEqual(edit.value.diagnostics, clean.value.diagnostics);
    const offset = source.lastIndexOf(name + "()");
    const position = edit.value.documents.get(entryPath).positionAt(offset);
    const hover = timed(() =>
      hoverAtPosition({ analysis: workspace.project(uri), uri, position }),
    );
    assert.deepEqual(
      hover.value,
      hoverAtPosition({ analysis: clean.value, uri, position }),
    );
    assert.ok(
      hover.value.contents.value.includes("revision " + (i + 1)),
      "stale hover after edit",
    );
    cached.push(edit.ms);
    fresh.push(clean.ms);
    lookup.push(hover.ms);
  }
  const speedup = median(fresh) / median(cached);
  console.log(
    JSON.stringify(
      {
        modules: count + 1,
        functionsPerLeaf,
        edits: runs,
        initialMs: initial.ms,
        medianCleanMs: median(fresh),
        medianPostEditMs: median(cached),
        medianHoverMs: median(lookup),
        speedup,
        peakRssMiB: process.resourceUsage().maxRSS / 1024,
      },
      null,
      2,
    ),
  );
  const threshold = Number(process.env.VOYD_LS_PERF_MIN_SPEEDUP ?? "0");
  assert.ok(
    speedup >= threshold,
    "Post-edit speedup " + speedup + " is below " + threshold,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

function leaf(name, revision) {
  const others = Array.from(
    { length: functionsPerLeaf - 1 },
    (_, i) => "pub fn " + name + "_extra_" + i + "() -> i32\n  " + i + "\n",
  );
  return [
    "/// revision " + revision,
    "pub fn " + name + "() -> i32 = " + revision,
    ...others,
  ].join("\n");
}

function positiveInteger(key, fallback) {
  const value = Number(process.env[key] ?? fallback);
  assert.ok(
    Number.isSafeInteger(value) && value > 0,
    key + " must be a positive integer",
  );
  return value;
}

function timed(run) {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
