import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "voyd-audit-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const harness = "tests/conformance/acceptance/language.test.ts";
const native = "tests/conformance/acceptance/language.voyd";
const runner = "tests/conformance/src/conformance.test.ts";
const manifest = "tests/conformance/manifest.json";
const ledger = "docs/testing/test-inventory.json";
const compiler = "packages/compiler/selfhost/__tests__/sample.test.ts";
const suite = {
  id: "example.value",
  entry: "cases/main.voyd",
  modes: ["debug", "optimized"],
  cases: [{ id: "example.value.main" }],
};

it("discovers both conformance inputs and keeps reviewed decisions on refresh", () => {
  const { run, read, write, remove } = project();
  expect(run("--write-inventory").status).toBe(0);
  const pending = read(ledger);
  expect(pending.map((entry) => entry.file)).toEqual([harness, native, runner]);
  for (const entry of pending) {
    expect(entry).toMatchObject({
      owner: "language-conformance",
      disposition: "needs-review",
    });
  }
  expect(run("--check").stderr).toContain("explicit ownership review");
  const approved = pending.map((entry) => ({
    ...entry,
    disposition: "portable-conformance",
    rationale: "Checks a public language result through an adapter.",
  }));
  write(ledger, approved);
  const check = run("--write-inventory", "--check", "--json");
  expect(check.status).toBe(0);
  expect(JSON.parse(check.stdout).map((entry) => entry.cases)).toEqual([
    1, 1, 1,
  ]);
  expect(read(ledger)).toEqual(approved);
  remove(native);
  expect(run("--check").stderr).toContain("stale removed-file entry");
  expect(run("--write-inventory", "--check").stderr).toContain(
    "missing conformance input",
  );
  expect(read(ledger)).toEqual(
    approved.filter((entry) => entry.file !== native),
  );
});

it("checks focused tests, compiler imports, duplicate IDs and missing entries together", () => {
  const { run, write } = project();
  const focus = ["it", "concurrent", "only"].join(".");
  write(harness, `${focus}("focused", () => {})`);
  const helper = "tests/conformance/src/helper.ts";
  write(helper, 'import "@voyd-lang/compiler"');
  write(manifest, {
    version: 2,
    suites: [suite, { ...suite, entry: "missing.voyd" }],
  });
  const { status, stderr } = run("--check");
  expect(status).not.toBe(0);
  expect(stderr).toContain(`${harness}: focused test`);
  expect(stderr).toContain(
    `${helper}: conformance tests may not import compiler internals`,
  );
  expect(stderr).toContain(`duplicate id ${suite.cases[0].id}`);
  expect(stderr).toContain("missing entry missing.voyd");
});

it("requires a dated compiler review with real portable IDs and explicit gaps", () => {
  const { run, read, write } = project();
  write(compiler, 'it("internal", () => {})');
  run("--write-inventory");
  const entries = read(ledger);
  const item = entries.find((entry) => entry.file === compiler);
  item.disposition = "compiler-local-with-portable-signal-and-gap";
  item.portableCaseIds = ["example.value.absent"];
  write(ledger, entries);
  const { stderr } = run("--check");
  expect(stderr).toContain("dated contract review");
  expect(stderr).toContain("unknown conformance case example.value.absent");
  expect(stderr).toContain("describe its portable backlog");
});

// Exercise the actual command against isolated files, without editing the
// repository or running any code in the synthetic test suites.
function project() {
  const dir = mkdtempSync(join(root, "project-"));
  const script = join(dir, "scripts/testing/audit-tests.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL("./audit-tests.mjs", import.meta.url), script);
  function write(name, data) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  }
  write(native, 'test "native":\n  assert(true)');
  write(harness, 'check("example", "pub fn main() = 1", 1)');
  write(runner, "registerConformanceTests()");
  write(manifest, { version: 2, suites: [suite] });
  write("tests/conformance/" + suite.entry, "pub fn main() = 1");
  write(ledger, []);
  return {
    write,
    read: (name) => JSON.parse(readFileSync(join(dir, name), "utf8")),
    remove: (name) => rmSync(join(dir, name)),
    run: (...args) =>
      spawnSync(process.execPath, [script, ...args], { encoding: "utf8" }),
  };
}
