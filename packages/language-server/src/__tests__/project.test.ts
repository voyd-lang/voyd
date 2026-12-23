import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  analyzeProject,
  autoImportActions,
  completionsAtPosition,
  definitionsAtPosition,
  documentSymbols,
  hoverAtPosition,
  prepareRenameAtPosition,
  referencesAtPosition,
  renameAtPosition,
  toFileUri,
  Workspace,
} from "../index.js";

const root = mkdtempSync(path.join(tmpdir(), "voyd-editor-")).replaceAll("\\", "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const entryPath = root + "/src/main.voyd";
const uri = toFileUri(entryPath);
const model = root + "/src/model.voyd";
const library = [
  "/// Current phase.",
  "pub union Stage",
  "  Sent { amount: i32 }",
  "  Waiting",
  "/// Double the initial count.",
  "pub fn twice(n: i32) -> i32 = n * 2",
  "pub object Profile { pub nickname?: String, secret: i32 }",
  "pub trait Clock",
  "  fn now(self) -> i64",
].join("\n");

function project(source: string) {
  const analysis = analyzeProject({
    entryPath,
    openDocuments: new Map([
      [entryPath, source],
      [model, library],
    ]),
  });
  const doc = analysis.documents.get(entryPath)!;
  const at = (offset: number) => ({ analysis, uri, position: doc.positionAt(offset) });
  return { analysis, doc, at };
}

describe("Voyd editor analysis", () => {
  const source = [
    "use src::model::{Stage, twice as advance}",
    "fn hold(value: Stage::Sent) -> Stage::Sent = value",
    "pub fn main() -> i32",
    "  let count = advance(21)",
    "  count",
  ].join("\n");
  const { analysis, at } = project(source);

  it("follows the selected variant and an import alias to their actual name tokens", () => {
    expect(analysis.diagnostics).toEqual([]);
    const owner = at(source.lastIndexOf("Stage::") + 1);
    expect(definitionsAtPosition(owner)).toEqual([
      {
        uri: toFileUri(model),
        range: { start: { line: 1, character: 10 }, end: { line: 1, character: 15 } },
      },
    ]);
    const variant = at(source.lastIndexOf("Sent") + 1);
    expect(definitionsAtPosition(variant)).toEqual([
      {
        uri: toFileUri(model),
        range: { start: { line: 2, character: 2 }, end: { line: 2, character: 6 } },
      },
    ]);
    const alias = at(source.lastIndexOf("advance") + 1);
    expect(hoverAtPosition(alias)?.contents).toMatchObject({
      kind: "markdown",
      value: expect.stringContaining("pub fn twice(n: i32) -> i32"),
    });
    expect(hoverAtPosition(alias)?.contents).toMatchObject({
      value: expect.stringContaining("Double the initial count."),
    });
    expect(referencesAtPosition({ ...alias, includeDeclaration: false })).toHaveLength(3);
  });

  it("renames a declaration across files without rewriting the local import alias", () => {
    const cursor = at(source.indexOf("twice"));
    const edit = renameAtPosition({ ...cursor, newName: "double_count" });
    const changes = edit!.changes!;
    expect(Object.keys(changes).sort()).toEqual([uri, toFileUri(model)].sort());
    const doc = analysis.documents.get(entryPath)!;
    expect(TextDocument.applyEdits(doc, changes[uri]!)).toBe(
      source.replace("twice", "double_count"),
    );
    expect(prepareRenameAtPosition(at(source.lastIndexOf("advance")))).toBeNull();
  });

  it("identifies an inferred local independently from a same-named parameter", () => {
    const code =
      "fn keep(count: i32) = count\npub fn main() -> i32\n  let count = 7\n  keep(count)";
    const { at, doc } = project(code);
    const use = at(code.lastIndexOf("count"));
    expect(hoverAtPosition(use)?.contents).toMatchObject({
      value: expect.stringContaining("count: i32"),
    });
    const changes = renameAtPosition({ ...use, newName: "total" })!.changes![uri]!;
    expect(TextDocument.applyEdits(doc, changes)).toBe(
      "fn keep(count: i32) = count\npub fn main() -> i32\n  let total = 7\n  keep(total)",
    );
    expect(renameAtPosition({ ...use, newName: "two words" })).toBeNull();
  });

  it("rejects a rename that would change which local an expression reads", () => {
    const code = "pub fn main() -> i32\n  let count = 7\n  let other = 4\n  count + other";
    const use = project(code).at(code.lastIndexOf("count"));
    expect(renameAtPosition({ ...use, newName: "other" })).toBeNull();
  });

  it("keeps bundled declarations read-only and exposes a navigable library URI", () => {
    const code = "fn hold(item: Optional<i32>) -> Optional<i32> = item";
    const use = project(code).at(code.indexOf("Optional") + 1);
    expect(definitionsAtPosition(use)[0]?.uri).toBe("voyd-library:/std/optional.voyd");
    expect(prepareRenameAtPosition(use)).toBeNull();
  });

  it("navigates to dependencies under the source root without offering to edit them", () => {
    const file = root + "/external/src/main.voyd";
    const dir = root + "/external/src/vendor/geometry/src";
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + "/pkg.voyd", "pub fn length() -> i32 = 7");
    const source = "use pkg::geometry::length\npub fn main() -> i32 = length()";
    const analysis = analyzeProject({
      entryPath: file,
      roots: { pkgDirs: ["vendor"] },
      openDocuments: new Map([[file, source]]),
    });
    expect(analysis.diagnostics).toEqual([]);
    const position = analysis.documents.get(file)!.positionAt(source.lastIndexOf("length"));
    const cursor = { analysis, uri: toFileUri(file), position };
    expect(definitionsAtPosition(cursor)[0]?.uri).toBe(toFileUri(dir + "/pkg.voyd"));
    expect(prepareRenameAtPosition(cursor)).toBeNull();
  });

  it("preserves UTF-16 ranges for diagnostics in CRLF files", () => {
    const code = 'pub fn main() -> i32\r\n  let result: i32 = "🌙"\r\n  result';
    const { analysis, doc } = project(code);
    const diagnostic = analysis.diagnosticsByUri.get(uri)![0]!;
    expect(diagnostic.message).toMatch(/i32.*String|String.*i32/);
    expect(doc.getText(diagnostic.range)).toBe('"🌙"');
    expect(diagnostic.range).toEqual({
      start: { line: 1, character: 20 },
      end: { line: 1, character: 24 },
    });
  });

  it.each([
    ["Stage::", ["Waiting", "Sent"]],
    ["Clock::", ["now"]],
    ["person?.", ["nickname"]],
  ] as const)("offers valid members while the expression ends in %s", (tail, expected) => {
    const code = "use src::model::all\nfn show(person: Optional<Profile>) -> i32\n  " + tail;
    const { at, analysis } = project(code);
    const diagnostics = [...analysis.diagnostics];
    const labels = completionsAtPosition(at(code.length)).map((item) => item.label);
    expect(labels.sort()).toEqual([...expected].sort());
    expect(analysis.diagnostics).toEqual(diagnostics);
  });

  it("offers only in-scope local names on a new line inside a function", () => {
    const code = "fn other(local: i32) = local\npub fn main() -> i32\n  let count = 1\n  ";
    const labels = completionsAtPosition(project(code).at(code.length)).map((item) => item.label);
    expect(labels).toContain("count");
    expect(labels).not.toContain("local");
  });

  it("completes only the exports of an aliased package", () => {
    const code = "use src::geo as tools\npub fn main() -> i32\n  tools::";
    const analysis = analyzeProject({
      entryPath,
      openDocuments: new Map([
        [entryPath, code],
        [root + "/src/geo/pkg.voyd", "pub use self::probes::length as measure"],
        [root + "/src/geo/probes.voyd", "pub fn length() -> i32 = 3\npub fn extra() -> i32 = 9"],
      ]),
    });
    const position = analysis.documents.get(entryPath)!.positionAt(code.length);
    const items = completionsAtPosition({ analysis, uri, position });
    expect(items.map((item) => item.label)).toEqual(["measure"]);
    expect(items[0]?.detail).toContain("fn length");
  });

  it("suggests unsaved source modules and manifests without ambiguous module paths", () => {
    const code = "use src::";
    const analysis = analyzeProject({
      entryPath,
      openDocuments: new Map([
        [entryPath, code],
        [model, library],
        [root + "/src/geo/pkg.voyd", ""],
        [root + "/src/ambiguous/pkg.voyd", ""],
        [root + "/src/ambiguous.voyd", ""],
      ]),
    });
    const position = analysis.documents.get(entryPath)!.positionAt(code.length);
    const items = completionsAtPosition({ analysis, uri, position });
    expect(items.map((item) => item.label).sort()).toEqual(["geo", "model"]);
  });

  it("groups variants, fields and tests by their source declarations", () => {
    const code = 'union Event\n  Changed { id: i32 }\n  Closed\ntest "event":\n  assert(true)';
    const symbols = documentSymbols(project(code).analysis, uri);
    expect(symbols).toMatchObject([
      {
        name: "Event",
        children: [{ name: "Changed", children: [{ name: "id" }] }, { name: "Closed" }],
      },
      { name: 'test "event"' },
    ]);
  });

  it("validates a sibling import and inserts it after file documentation", () => {
    const code = "//! Example.\r\npub fn main() -> i32\r\n  twice(21)";
    const { analysis, doc } = project(code);
    const fixes = autoImportActions({
      analysis,
      documentUri: uri,
      diagnostics: analysis.diagnosticsByUri.get(uri)!,
    });
    expect(fixes).toHaveLength(1);
    const source = TextDocument.applyEdits(doc, fixes[0]!.edit!.changes![uri]!);
    expect(source).toBe(code.replace("pub fn", "use super::model::twice\r\npub fn"));
    expect(project(source).analysis.diagnostics).toEqual([]);
  });

  it("reuses one analysis across queries and invalidates disk and unsaved dependencies", () => {
    const workspace = new Workspace();
    const module = root + "/math.voyd";
    const main = toFileUri(root + "/main.voyd");
    const entry = "use src::math::value\npub fn main() -> i32 = value()";
    const original = "pub fn value() -> i32 = 3";
    writeFileSync(module, original);
    workspace.update(main, entry);
    const first = workspace.project(main);
    expect(first.diagnostics).toEqual([]);
    expect(workspace.project(main)).toBe(first);
    workspace.update(toFileUri(module), "pub fn value() -> bool = true");
    expect(workspace.project(main).diagnosticsByUri.get(main)?.[0]?.message).toContain("bool");
    workspace.close(toFileUri(module));
    expect(workspace.project(main).diagnostics).toEqual([]);
    writeFileSync(module, "pub fn value() -> i32 = false");
    workspace.invalidate();
    expect(workspace.project(main).diagnosticsByUri.has(toFileUri(module))).toBe(true);
  });

  it("uses the importing application when a package in the same directory omits the module", () => {
    const workspace = new Workspace();
    const dir = root + "/app/src";
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + "/pkg.voyd", "pub fn local() -> i32 = 3");
    const main = toFileUri(dir + "/main.voyd");
    const model = toFileUri(dir + "/model.voyd");
    workspace.update(main, "use src::model::scale\npub fn main() -> i32 = scale()");
    workspace.update(model, "pub fn scale() -> i32 = 7");
    const analysis = workspace.project(model);
    expect(analysis).toBe(workspace.project(main));
    const references = referencesAtPosition({
      analysis,
      uri: model,
      position: { line: 0, character: 8 },
      includeDeclaration: false,
    });
    expect(references.map((ref) => ref.uri)).toEqual([main, main]);
  });
});
