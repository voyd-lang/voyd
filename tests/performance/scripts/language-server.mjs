import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  Workspace,
  analyzeProject,
  hoverAtPosition,
  renameAtPosition,
  toFileUri,
} from "@voyd-lang/language-server";
import { editorProject } from "./editor-project.mjs";

const count = positiveInteger("VOYD_LS_PERF_LEAF_COUNT", 500);
const runs = positiveInteger("VOYD_LS_PERF_EDIT_RUNS", 5);
const functionsPerLeaf = positiveInteger("VOYD_LS_PERF_FUNCTIONS", 1);
const interactive = process.argv.includes("--interactive");
const fields = interactive && process.argv.includes("--fields");
const root = mkdtempSync(join(tmpdir(), "voyd-editor-bench-")).replaceAll(
  "\\",
  "/",
);
try {
  const { modules, source, entryPath, file, leaf, openDocuments } =
    editorProject({ root, count, functionsPerLeaf, fields });
  const uri = toFileUri(entryPath);
  const workspace = new Workspace();
  openDocuments.forEach((text, modulePath) =>
    workspace.update(toFileUri(modulePath), text),
  );
  if (interactive) {
    interactions({
      workspace,
      path: file(modules[0]),
      source: leaf(modules[0], 0),
    });
  } else if (process.argv.includes("--retained")) {
    retained({ workspace, uri, entryPath, source, modules, leaf, file });
  } else {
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
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

// Exercise the workspace paths used by rename and diagnostics. The optional
// call chain propagates an inferred effect against the checker's visit order.
function interactions({ workspace, path, source }) {
  const depth = process.env.VOYD_LS_PERF_EFFECT_DEPTH
    ? positiveInteger("VOYD_LS_PERF_EFFECT_DEPTH")
    : 0;
  const uri = toFileUri(path);
  const lines = [source];
  if (depth) {
    lines.push("trait Clock", "  fn now(self) -> i32");
    for (let i = 0; i < depth; i++) {
      const call = i === 0 ? "Clock::now()" : "tick_" + (i - 1) + "()";
      lines.push("fn tick_" + i + "() -> i32 = " + call);
    }
  }
  const prefix = lines.join("\n") + "\n";
  const term = depth ? "tick_" + (depth - 1) + "()" : "1";
  const type = fields ? "Item" : "i32";
  const field = fields ? ".value" : "";
  const code = (name, use = name) =>
    prefix + `fn adjust(${name}: ${type}) -> i32 = ${use}${field} + ${term}`;
  const check = (text) =>
    timed(() => {
      workspace.update(uri, text);
      return workspace.project(uri);
    });
  let name = "amount";
  const initial = check(code(name));
  assert.deepEqual(initial.value.diagnostics, []);
  const rename = [],
    apply = [],
    error = [],
    repair = [];
  for (let i = 0; i < runs; i++) {
    const analysis = workspace.project(uri);
    const doc = analysis.documents.get(path);
    const position = doc.positionAt(prefix.length + "fn adjust(".length);
    const newName = name === "amount" ? "amount_id" : "amount";
    const result = timed(() =>
      renameAtPosition({ analysis, uri, position, newName }),
    );
    const edits = result.value.changes[uri];
    assert.equal(edits.length, 2);
    const edited = edits.reduceRight(
      (text, { range, newText }) =>
        text.slice(0, doc.offsetAt(range.start)) +
        newText +
        text.slice(doc.offsetAt(range.end)),
      doc.getText(),
    );
    assert.equal(edited, code(newName));
    const accepted = check(edited);
    assert.deepEqual(accepted.value.diagnostics, []);
    const broken = check(code(newName, "missing"));
    assert.equal(broken.value.diagnostics[0]?.code, "resolve");
    const fixed = check(edited);
    assert.deepEqual(fixed.value.diagnostics, []);
    const row = fixed.value.inferredEffects.find(
      (item) => item.span.file === path && item.span.start === prefix.length,
    );
    assert.deepEqual(row?.effects, depth ? ["Clock"] : []);
    rename.push(result.ms);
    apply.push(accepted.ms);
    error.push(broken.ms);
    repair.push(fixed.ms);
    name = newName;
  }
  console.log(
    JSON.stringify(
      {
        modules: count + (fields ? 2 : 1),
        fields,
        functionsPerLeaf,
        effectDepth: depth,
        edits: runs,
        initialMs: initial.ms,
        medianRenameMs: median(rename),
        medianApplyMs: median(apply),
        medianErrorMs: median(error),
        medianRepairMs: median(repair),
        peakRssMiB: process.resourceUsage().maxRSS / 1024,
      },
      null,
      2,
    ),
  );
}

// Measure a single workspace separately. Clean reference projects and
// forced collections must never perturb the ordinary timing comparison.
function retained({ workspace, uri, entryPath, source, modules, leaf, file }) {
  if (!global.gc) throw Error("--retained requires node --expose-gc");
  function memory() {
    global.gc();
    global.gc();
    const { heapUsed, external, arrayBuffers, rss } = process.memoryUsage();
    return { heapUsed, external, arrayBuffers, rss };
  }
  function query(name, revision) {
    const analysis = workspace.project(uri);
    assert.deepEqual(analysis.diagnostics, []);
    const offset = source.lastIndexOf(name + "()");
    const position = analysis.documents.get(entryPath).positionAt(offset);
    const hover = hoverAtPosition({ analysis, uri, position });
    assert(hover.contents.value.includes("revision " + revision));
  }
  const before = memory();
  query(modules[0], 0);
  const first = memory();
  const after = [];
  for (let i = 0; i < runs; i++) {
    const name = modules[i % modules.length];
    workspace.update(toFileUri(file(name)), leaf(name, i + 1));
    query(name, i + 1);
    if ((i + 1) % 5 === 0 || i + 1 === runs)
      after.push({ edits: i + 1, ...memory() });
  }
  for (const name of modules) workspace.close(toFileUri(file(name)));
  workspace.close(uri);
  const closed = memory();
  console.log(
    JSON.stringify({
      modules: count + 1,
      functionsPerLeaf,
      before,
      first,
      after,
      closed,
    }),
  );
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
