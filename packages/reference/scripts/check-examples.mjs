import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mock } from "node:test";
import { createSdk, generateBindings, grant } from "@voyd-lang/sdk";
import { mountVxProgram } from "@voyd-lang/vx-dom/browser";
import { Window } from "happy-dom";
import { start, page, restore } from "../examples/vx.ts";
import { directory, files } from "./examples.mjs";

const sdk = createSdk();
const views = new Map([
  ["picker.voyd", ["Selected: None", []]],
  ["counter.voyd", ["Count: 0", []]],
  ["notes.voyd", ["Try ferry or Garden", ["sleep"]]],
  ["notebook.voyd", ["Harbor", []]],
  ["timer.voyd", ["Ticks: 0", ["timers", "document"]]],
  ["editors.voyd", ["Toggle A", ["sleep"]]],
  [
    "browser.voyd",
    [
      "/notes",
      [
        "location",
        "navigation",
        "storage-read",
        "storage-write",
        "document",
        "keyboard",
      ],
    ],
  ],
  ["canvas.voyd", ["Press and drag", ["canvas-draw"]]],
]);
const results = new Map([
  ["square.voyd", 25],
  ["markup.voyd", "Start 12(34)"],
  ["area.voyd", 42],
  ["first.voyd", 42],
  ["values.voyd", 42],
  ["percentage.voyd", "out of range"],
  ["counts.voyd", 2],
  ["modules/main.voyd", 42],
  ["json.voyd", "guest"],
]);

let tests = 0;
for (const file of files().filter((name) => name.endsWith(".voyd"))) {
  try {
    await check(file);
  } catch (error) {
    throw new Error("Failed reference example " + file, { cause: error });
  }
}
assert.equal(results.size, 0, "Missing examples: " + [...results.keys()]);
assert.equal(views.size, 0, "Missing VX examples: " + [...views.keys()]);
await checkSdk();
const { answer } = await import("../examples/host.ts");
assert.equal(answer, 42);
console.log(
  "Passed",
  tests,
  "Voyd tests and checked the reference programs and SDK examples.",
);

async function checkSdk() {
  // Assert the output a reader sees, including the deliberate analysis error.
  const lines = [];
  const log = mock.method(console, "log", (...args) => lines.push(args));
  try {
    await import("../examples/sdk.ts");
  } finally {
    log.mock.restore();
  }
  const [double, area, summary, diagnostic, missing, allowed, output, counter] =
    lines;
  assert.equal(lines.length, 8);
  assert.deepEqual(double, [42]);
  assert.deepEqual(area, [42]);
  assert.deepEqual(summary, [1, 0]);
  assert.match(diagnostic[0], /missing/);
  assert.deepEqual(missing, [
    [{ kind: "operation", id: "voyd.std.output.write", reason: "missing" }],
  ]);
  assert.deepEqual(allowed, [[]]);
  assert.deepEqual(output, ["hello\nhello\n"]);
  assert.deepEqual(counter, [42]);
}

async function check(file) {
  const entryPath = resolve(directory, file);
  const program = await sdk.compile({ entryPath, includeTests: true });
  if (file === "invalid-point.voyd") {
    assert.equal(program.success, false);
    const [error] = program.diagnostics;
    assert.equal(error.phase, "type");
    assert.match(error.message, /Point/);
    const { start, end } = error.span;
    assert.equal(
      readFileSync(entryPath, "utf8").slice(start, end),
      "coordinates",
    );
    return;
  }
  assert(program.success, JSON.stringify(program.diagnostics));
  if (program.tests.length) {
    const summary = await program.runTests();
    for (const result of summary.results) {
      if (result.status === "failed")
        throw new Error(result.test.title, { cause: result.error });
    }
    assert.equal(summary.passed, program.tests.length);
    tests += summary.passed;
  }
  const entryName = "main";
  if (results.has(file)) {
    assert.equal(await program.run({ entryName }), results.get(file));
    results.delete(file);
  } else if (views.has(file)) {
    await checkView(file, program);
    views.delete(file);
  } else if (file === "database/pkg.voyd") {
    assert.equal(
      generateBindings(program),
      readFileSync(
        resolve(directory, "generated/grants.ts"),
        "utf8",
      ).replaceAll("\r\n", "\n"),
      "Stale database bindings. Run npm -w @voyd-lang/reference run generate:examples.",
    );
  } else if (file === "article.voyd") {
    assert.equal(
      await program.run({ entryName }),
      '<main><article><a href="index.html">← All notes</a><h1>Salt &amp; Pine</h1><p>The first ferry.</p></article></main>',
    );
  } else if (file === "routes.voyd") {
    await checkRoutes(program);
  } else if (file === "output.voyd" || file === "input.voyd") {
    const lines = [];
    const grants = [grant.output((line) => lines.push(line))];
    if (file === "input.voyd") grants.push(grant.input(() => "Ada"));
    await program.run({ entryName, grants });
    assert.equal(
      lines.join(""),
      file === "input.voyd" ? "Hello, Ada\n" : "The answer is 42\n",
    );
  } else if (file === "counter-service.voyd") {
    const read = grant.handler("example.counter.read", (control) =>
      control.resume(41),
    );
    assert.equal(await program.run({ entryName, grants: [read] }), 42);
  } else {
    assert(
      !program.artifact.exports.main,
      "Add a check for the result of main()",
    );
  }
}

async function checkView(file, program) {
  const [expected, services] = views.get(file);
  const win = new Window({ url: "https://vx.test/notes" });
  const container = win.document.body;
  const notes = file === "notes.voyd";
  try {
    const app = notes
      ? start(container, program.module)
      : mountVxProgram({ container, program, services });
    try {
      await app.ready;
      if (file === "notebook.voyd") {
        // Observe the message delivered by the task using the local Notes provider.
        await Promise.race([app.outcome, win.happyDOM.waitUntilComplete()]);
      }
      assert(container.textContent.includes(expected), container.textContent);
    } finally {
      await app.dispose();
    }
    if (notes) {
      container.innerHTML = await page(program);
      const hydrated = restore(win.document, program.module);
      try {
        await hydrated.ready;
        assert.equal(container.querySelector("input").value, "ferry");
        assert.equal(container.querySelector("p").textContent, "First ferry");
      } finally {
        await hydrated.dispose();
      }
    }
  } finally {
    await win.happyDOM.close();
  }
}

async function checkRoutes(program) {
  const server = await sdk.serveWebModule({ wasm: program.module, port: 0 });
  try {
    const get = (path) => fetch(new URL(path, server.url));
    const user = await get("/api/users/42");
    assert.deepEqual(await user.json(), { id: 42, verbose: false });
    const verbose = await get("/api/users/42?verbose=true");
    assert.deepEqual(await verbose.json(), { id: 42, verbose: true });
    const invalid = await get("/api/users/abc");
    assert.equal(invalid.status, 400);
    await invalid.body?.cancel();
  } finally {
    await server.close();
  }
}
