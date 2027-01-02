import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  analyzeProject,
  autoImportActions,
  codeActions,
  completionsAtPosition,
  definitionsAtPosition,
  typeDefinitionsAtPosition,
  documentSymbols,
  hoverAtPosition,
  prepareRenameAtPosition,
  referencesAtPosition,
  renameAtPosition,
  toFileUri,
  Workspace,
} from "../index.js";

const root = mkdtempSync(path.join(tmpdir(), "voyd-editor-")).replaceAll(
  "\\",
  "/",
);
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
  "pub obj Profile { nickname?: String, priv secret: i32 }",
  "pub trait Clock",
  "  fn now(self) -> i64",
  "pub trait Supply<T>",
  "  fn take(self, index: i32) -> T",
  "use pkg::vx::{ Html, markup }",
  "pub fn Badge({ mood: String, aria_label?: String }) -> Html = markup::child(mood)",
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
  const at = (offset: number) => ({
    analysis,
    uri,
    position: doc.positionAt(offset),
  });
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

  it("keeps attribute aliases local while navigating applications and template queries", () => {
    const text = `use src::model::label as tag
derive Names for obj T
  requires f in T.fields: @tag
  impl T
    each f in T.fields where f.has(tag):
      fn $f() -> String = $f.attr(tag)?.value ?? $f.attr(src::model::label).value
@derive(Names)
obj Item { @tag("id") code: i32 }`;
    const analysis = analyzeProject({
      entryPath,
      openDocuments: new Map([
        [entryPath, text],
        [model, "pub attribute label(value: String) on field"],
      ]),
    });
    expect(analysis.diagnostics).toEqual([]);
    const at = (offset: number) => ({
      analysis,
      uri,
      position: analysis.documents.get(entryPath)!.positionAt(offset),
    });
    for (const match of text.matchAll(/tag/g)) {
      const cursor = at(match.index! + 1);
      expect(definitionsAtPosition(cursor)[0]?.uri).toBe(toFileUri(model));
      expect(hoverAtPosition(cursor)?.contents).toMatchObject({
        value: expect.stringContaining(
          "pub attribute label(value: String) on field",
        ),
      });
    }
    const site = at(text.lastIndexOf("@tag") + 2);
    expect(
      referencesAtPosition({ ...site, includeDeclaration: false }),
    ).toHaveLength(7);
    expect(completionsAtPosition(site).map((item) => item.label)).toEqual([
      "tag",
    ]);
    expect(
      completionsAtPosition(at(text.indexOf("attr(tag") + 6)).map(
        (item) => item.label,
      ),
    ).toEqual(["tag"]);
    expect(
      completionsAtPosition(at(text.indexOf("value") + 1)).map(
        (item) => item.label,
      ),
    ).toEqual(["value"]);
    expect(
      completionsAtPosition(at(text.lastIndexOf("value") + 1)).map(
        (item) => item.label,
      ),
    ).toEqual(["value"]);
    const alias = renameAtPosition({
      ...site,
      analysis: { ...analysis, isEditable: (file) => file === entryPath },
      newName: "column",
    });
    expect(alias?.changes?.[uri]).toHaveLength(5);
    expect(alias?.changes?.[toFileUri(model)]).toBeUndefined();
    const original = renameAtPosition({
      ...at(text.indexOf("label")),
      newName: "column",
    });
    expect(original?.changes?.[uri]).toHaveLength(2);
    expect(original?.changes?.[toFileUri(model)]).toHaveLength(1);
  });

  it("offers imported derivations and follows generated calls without confusing their shared source token", () => {
    const text = `use std::debug::Debug as Show
@derive(Show)
obj Note { id: i32 }
pub fn main() -> String
  let note = Note { id: 42 }
  note.debug() + note.debug()`;
    const { at, analysis } = project(text);
    expect(analysis.diagnostics).toEqual([]);
    const site = text.indexOf("Show)");
    const call = at(text.indexOf("debug()") + 1);
    expect(
      completionsAtPosition(at(site + 2)).map((item) => item.label),
    ).toEqual(["Show"]);
    expect(definitionsAtPosition(at(site + 1))[0]?.uri).toContain("debug");
    expect(hoverAtPosition(call)?.contents).toMatchObject({
      value: expect.stringMatching(
        /fn debug\(self\) -> String[\s\S]*Derived by std::debug::Debug/,
      ),
    });
    expect(definitionsAtPosition(call)[0]?.range.start).toEqual({
      line: 1,
      character: 8,
    });
    expect(
      referencesAtPosition({ ...call, includeDeclaration: false }),
    ).toHaveLength(2);
    expect(prepareRenameAtPosition(call)).toBeNull();
    expect(
      completionsAtPosition(at(text.indexOf("debug()"))).map(
        (item) => item.label,
      ),
    ).toContain("debug");
  });

  it("completes static derivations and anchors each method to its own variant", () => {
    const text = `derive Tags for union T
  impl T
    each V in T.variants:
      fn $snake_case(V.name)() -> String = $V.name
@derive(Tags)
union Msg
  Saved
  Deleted
pub fn main() -> String = Msg::saved()`;
    const { at, analysis } = project(text);
    expect(analysis.diagnostics).toEqual([]);
    const start = text.indexOf("saved()");
    expect(completionsAtPosition(at(start)).map((item) => item.label)).toEqual(
      expect.arrayContaining(["saved", "deleted"]),
    );
    expect(definitionsAtPosition(at(start + 2))[0]?.range.start).toEqual({
      line: 6,
      character: 2,
    });
    expect(hoverAtPosition(at(start + 2))?.contents).toMatchObject({
      value: expect.stringContaining("fn saved() -> String"),
    });
  });

  it("follows the selected variant and an import alias to their actual name tokens", () => {
    expect(analysis.diagnostics).toEqual([]);
    const owner = at(source.lastIndexOf("Stage::") + 1);
    expect(definitionsAtPosition(owner)).toEqual([
      {
        uri: toFileUri(model),
        range: {
          start: { line: 1, character: 10 },
          end: { line: 1, character: 15 },
        },
      },
    ]);
    const variant = at(source.lastIndexOf("Sent") + 1);
    expect(definitionsAtPosition(variant)).toEqual([
      {
        uri: toFileUri(model),
        range: {
          start: { line: 2, character: 2 },
          end: { line: 2, character: 6 },
        },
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
    expect(
      referencesAtPosition({ ...alias, includeDeclaration: false }),
    ).toHaveLength(3);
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
    expect(
      prepareRenameAtPosition(at(source.lastIndexOf("advance"))),
    ).toBeNull();
  });

  it("identifies an inferred local independently from a same-named parameter", () => {
    const code =
      "fn keep(count: i32) = count\npub fn main() -> i32\n  let count = 7\n  keep(count)";
    const { at, doc } = project(code);
    const use = at(code.lastIndexOf("count"));
    expect(hoverAtPosition(use)?.contents).toMatchObject({
      value: expect.stringContaining("count: i32"),
    });
    const changes = renameAtPosition({ ...use, newName: "total" })!.changes![
      uri
    ]!;
    expect(TextDocument.applyEdits(doc, changes)).toBe(
      "fn keep(count: i32) = count\npub fn main() -> i32\n  let total = 7\n  keep(total)",
    );
    expect(renameAtPosition({ ...use, newName: "two words" })).toBeNull();
  });

  it("rejects a rename that would change which local an expression reads", () => {
    const code =
      "pub fn main() -> i32\n  let count = 7\n  let other = 4\n  count + other";
    const use = project(code).at(code.lastIndexOf("count"));
    expect(renameAtPosition({ ...use, newName: "other" })).toBeNull();
  });

  it("keeps bundled declarations read-only and exposes a navigable library URI", () => {
    const code = "fn hold(item: Optional<i32>) -> Optional<i32> = item";
    const use = project(code).at(code.indexOf("Optional") + 1);
    expect(definitionsAtPosition(use)[0]?.uri).toBe(
      "voyd-library:/std/optional.voyd",
    );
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
    const position = analysis.documents
      .get(file)!
      .positionAt(source.lastIndexOf("length"));
    const cursor = { analysis, uri: toFileUri(file), position };
    expect(definitionsAtPosition(cursor)[0]?.uri).toBe(
      toFileUri(dir + "/pkg.voyd"),
    );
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
    ["person\n    ?.", ["nickname"]],
  ] as const)(
    "offers valid members while the expression ends in %s",
    (tail, expected) => {
      const code =
        "use src::model::all\nfn show(person: Optional<Profile>) -> i32\n  " +
        tail;
      const { at, analysis } = project(code);
      const diagnostics = [...analysis.diagnostics];
      const labels = completionsAtPosition(at(code.length)).map(
        (item) => item.label,
      );
      expect(labels.sort()).toEqual([...expected].sort());
      expect(analysis.diagnostics).toEqual(diagnostics);
    },
  );

  it("uses the receiver's instantiated type through nested calls, records and subscripts", () => {
    const start = [
      "use src::model::Profile",
      "obj Box<T> { item: T }",
      "impl<T> Box<T>",
      "  fn get(self) -> T = self.item",
      "impl Box<i32>",
      "  fn doubled(self) -> i32 = self.item * 2",
      "fn id<T>(item: T) -> T = item",
      "fn show(box: Box<Profile>, items: Array<Profile>, nested: Array<Optional<Profile>>)",
      "  ",
    ].join("\n");
    const items = (tail: string) => {
      const code = start + tail;
      const { at, analysis } = project(code);
      const original = [...analysis.diagnostics];
      const result = completionsAtPosition(at(code.length));
      expect(analysis.diagnostics).toEqual(original);
      expect(analysis.members).toBeUndefined();
      return result;
    };
    const labels = (tail: string) =>
      items(tail)
        .map((item) => item.label)
        .sort();
    expect(labels("box.")).toEqual(["get", "item", "match"]);
    expect(items("id(box).it")).toMatchObject([
      { label: "item", detail: "item: Profile" },
    ]);
    for (const expression of [
      "id(box).item.",
      "box.get().",
      "box\n    .get()\n    .",
      "(box.item).",
      "id(id(box.item).",
      "(box, 1).0.item.",
    ]) {
      expect(labels(expression), expression).toEqual(["match", "nickname"]);
    }
    expect(labels("id({ record: { title: 42 } }).record.")).toEqual([
      "match",
      "title",
    ]);
    expect(labels("items[0]?.")).toEqual(["nickname"]);
    expect(labels("nested[0]?.")).not.toContain("nickname");
  });

  it("finds trait dependencies, narrowed cases and member tokens inside unfinished expressions", () => {
    const start = [
      "use pkg::vx::all",
      "use src::model::{Stage, Clock}",
      "trait Device: Clock",
      "  fn reset(~self) -> void",
      "  fn maker() -> i32",
      "fn id<T>(x: T) -> T = x",
      "fn show<T: Device>(device: T, stage: Stage)",
      "  ",
    ].join("\n");
    const labels = (tail: string) => {
      const code = start + tail;
      return completionsAtPosition(project(code).at(code.length))
        .map((item) => item.label)
        .sort();
    };
    expect(labels("id(device).")).toEqual(["match", "now", "reset"]);
    expect(labels("if stage is Stage::Sent:\n    stage.")).toEqual([
      "amount",
      "match",
    ]);
    expect(labels("match stage\n    Sent: stage.")).toEqual([
      "amount",
      "match",
    ]);
    expect(labels("<main>\n    <h1>{id(device).no")).toEqual(["now"]);
    expect(labels("<input value={id(device).re")).toEqual(["reset"]);
    expect(labels('"time ${id(device).no')).toEqual(["now"]);
  });

  it("uses the receiver at the cursor in a valid document without leaking a caller specialization", () => {
    const source = [
      "obj Leaf { name: String }",
      "obj Bag<T> { item: T }",
      "fn use_leaf(b: Bag<Leaf>) -> String = get(b).name",
      "fn get<T>(b: Bag<T>) -> T = b.item",
    ].join("\n");
    const { at, analysis } = project(source);
    expect(analysis.diagnostics).toEqual([]);
    const member = (key: string) =>
      completionsAtPosition(at(source.indexOf(key) + 2));
    expect(member(".name")).toMatchObject([
      { label: "name", detail: "name: String" },
    ]);
    expect(member(".item")).toMatchObject([
      { label: "item", detail: "item: T" },
    ]);
    expect(analysis.diagnostics).toEqual([]);
  });

  it("offers candidate inputs only while an overload remains unresolved", () => {
    const start = [
      "obj User { name: String }",
      "obj Team { size: i32 }",
      "fn print(value: String) -> void = void",
      "fn print(value: i32) -> void = void",
      "fn visit(work: fn(User) -> void) -> void = void",
      "fn visit(work: fn(Team) -> void) -> void = void",
      "fn main() -> void",
    ].join("\n");
    const labels = (parameter: string, value: string) => {
      const code =
        start + "\n  visit do(" + parameter + "):\n    print(person." + value;
      const position = code.length - value.length;
      return completionsAtPosition(project(code).at(position))
        .map((item) => item.label)
        .sort();
    };
    expect(labels("person", "")).toEqual(["match", "name", "size"]);
    expect(labels("person: User", "")).toEqual(["match", "name"]);
    expect(labels("person", "size)")).toEqual(["match", "size"]);
  });

  it("navigates a local optional to its payload's imported type declaration", () => {
    const code = [
      "use src::model::Profile as User",
      "fn display(users: Array<User>) -> Optional<User>",
      "  let selected = users[0]",
      "  selected",
    ].join("\n");
    const { at, analysis } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const cursor = at(code.lastIndexOf("selected"));
    const [location] = typeDefinitionsAtPosition(cursor);
    expect(location?.uri).toBe(toFileUri(model));
    expect(analysis.documents.get(model)!.getText(location!.range)).toBe(
      "Profile",
    );
    expect(definitionsAtPosition(cursor)[0]!.range.start.line).toBe(2);
  });

  it("offers only in-scope local names on a new line inside a function", () => {
    const code =
      "fn other(local: i32) = local\npub fn main() -> i32\n  let count = 1\n  ";
    const labels = completionsAtPosition(project(code).at(code.length)).map(
      (item) => item.label,
    );
    expect(labels).toContain("count");
    expect(labels).not.toContain("local");
  });

  it("keeps generic names in diagnostics stable across unrelated edits", () => {
    for (const prefix of ["", "fn keep<U>(x: U) -> U = x\n"]) {
      const code =
        prefix + "fn wrong<T>(x: T) -> { '$34:F': fn(limit?: T): () -> T } = 1";
      const { analysis, doc } = project(code);
      const [diagnostic] = analysis.diagnosticsByUri.get(uri)!;
      expect(diagnostic!.message).toContain(
        "Expected { '$34:F': fn(limit?: T): () -> T } but found i32",
      );
      expect(doc.getText(diagnostic!.range)).toBe("1");
    }
  });

  it("uses the complete quoted field token and inserts its source spelling", () => {
    const code = [
      "obj Book { 'book-title': String }",
      "fn title(book: Book) -> String = book.'book-title'",
    ].join("\n");
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const member = at(code.lastIndexOf("'book-title'"));
    const [location] = definitionsAtPosition(member);
    expect(doc.getText(location!.range)).toBe("'book-title'");
    expect(doc.getText(hoverAtPosition(member)!.range)).toBe("'book-title'");
    const partial = code.slice(0, code.lastIndexOf("'book-title'"));
    expect(
      completionsAtPosition(project(partial).at(partial.length)),
    ).toContainEqual(
      expect.objectContaining({
        label: "book-title",
        insertText: "'book-title'",
      }),
    );
  });

  it("keeps grouped values linked to their bindings without inventing a field reference", () => {
    const code = [
      "obj Box { amount: i32 }",
      "fn total({ amount: i32 }) -> i32 = amount",
      "fn read(source: Box) -> i32 = total(source) + source.amount",
    ].join("\n");
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const uses = referencesAtPosition({
      ...at(code.indexOf("amount")),
      includeDeclaration: false,
    });
    expect(uses.map(({ range }) => doc.getText(range))).toEqual(["amount"]);
    const [binding] = definitionsAtPosition(at(code.indexOf("source) +") + 2));
    expect(doc.getText(binding!.range)).toBe("source");
  });

  it("shows the declaring type parameter throughout a generic body checked at several types", () => {
    const code = [
      "fn relay<U>(value: U) = keep(value)",
      "fn keep<T>(input: T)",
      "  let answer = input",
      "  answer",
      "pub fn count() = keep(42)",
      "pub fn enabled() = keep(false)",
    ].join("\n");
    const { analysis, at } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    for (const [word, signature] of [
      ["keep(42)", "fn keep<T>(input: T) -> T"],
      ["input", "input: T"],
      ["answer", "answer: T"],
      ["enabled", "pub fn enabled() -> bool"],
    ]) {
      const use = at(code.lastIndexOf(word));
      expect(hoverAtPosition(use)?.contents).toEqual({
        kind: "markdown",
        value: "~~~voyd\n" + signature + "\n~~~",
      });
    }
  });

  it("keeps declaration locations for equal record layouts passed through a generic call", () => {
    const code = [
      "fn relay<T>(item: T) -> T = item",
      "fn first(v: Optional<{ title: String }>) -> Optional<String> = relay(v)?.title",
      "fn second(v: Optional<{ title: String }>) -> Optional<String> = relay(v)?.title",
    ].join("\n");
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const first = at(code.indexOf("?.title") + 2);
    const second = at(code.lastIndexOf("?.title") + 2);
    expect(definitionsAtPosition(first)[0]?.range.start).toEqual(
      doc.positionAt(code.indexOf("title:")),
    );
    expect(definitionsAtPosition(second)[0]?.range.start).toEqual(
      doc.positionAt(code.lastIndexOf("title:")),
    );
    expect(
      referencesAtPosition({ ...second, includeDeclaration: false }),
    ).toHaveLength(1);
  });

  it("navigates to the field that wins a type spread", () => {
    const code = [
      "obj Page { title: String, body: String }",
      "type Draft = { ...Page, body: i32 }",
      "fn title(page: { ...Page }) -> String = page.title",
      "fn size(draft: Draft) -> i32 = draft.body",
    ].join("\n");
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    for (const [use, field] of [
      [".title", "title: String"],
      [".body", "body: i32"],
    ] as const) {
      const site = at(code.indexOf(use) + 1);
      expect(definitionsAtPosition(site)[0]?.range.start).toEqual(
        doc.positionAt(code.indexOf(field)),
      );
    }
  });

  it("uses the alias's source declaration when two visible types have the same spelling", () => {
    const code = [
      "use src::north::Profile as North",
      "use src::south::Profile as South",
      "fn show(person: South) -> i32 = person.",
    ].join("\n");
    const module = (area: string) =>
      [
        "pub obj Profile { " + area + ": i32 }",
        "impl Profile",
        "  priv fn hidden(self) -> i32 = 0",
        "  fn " + area + "_code(self) -> i32 = self." + area,
      ].join("\n");
    const analysis = analyzeProject({
      entryPath,
      openDocuments: new Map([
        [entryPath, code],
        [root + "/src/north.voyd", module("north")],
        [root + "/src/south.voyd", module("south")],
      ]),
    });
    const position = analysis.documents.get(entryPath)!.positionAt(code.length);
    expect(
      completionsAtPosition({ analysis, uri, position })
        .map((item) => item.label)
        .sort(),
    ).toEqual(["match", "south", "south_code"]);
  });

  it("scopes static completions to the declaring module and resolves renamed impl targets", () => {
    const library = [
      "mod model",
      "  pub obj Account {}",
      "  impl Account",
      "    fn make() -> Account = Account {}",
      "    priv fn secret() -> i32 = 7",
    ].join("\n");
    const labels = (tail: string) => {
      const code = library + "\n" + tail;
      return completionsAtPosition(project(code).at(code.length))
        .map((item) => item.label)
        .sort();
    };
    expect(labels("  fn use_local() = Account::")).toEqual(["make", "secret"]);
    expect(
      labels(
        [
          "use self::model::Account as User",
          "impl User",
          "  fn empty() -> User = User {}",
          "fn use_import() = User::",
        ].join("\n"),
      ),
    ).toEqual(["empty", "make"]);
  });

  it("offers only in-scope declarations and exports in nested modules", () => {
    const declarations = [
      "obj LocalOnly {}",
      "mod outer",
      "  mod inner",
      "    pub obj Entry {}",
      "    obj Hidden {}",
    ];
    const labels = (expression: string) => {
      const code = [...declarations, "  fn test() = " + expression].join("\n");
      return completionsAtPosition(project(code).at(code.length)).map(
        (item) => item.label,
      );
    };
    expect(labels("Local")).not.toContain("LocalOnly");
    expect(labels("inner::")).toEqual(["Entry"]);
  });

  it("resolves an operation in both a call and an aliased generic handler clause", () => {
    const code = [
      "use src::model::Supply as Queue",
      "type Job = Queue<Optional<String>>",
      "fn fetch(): Job -> Optional<String> = Job::take(1)",
      "pub fn main() -> Optional<String>",
      "  try",
      "    fetch()",
      "  Queue<Optional<String>>::take(tail, index: i32):",
      "    tail(None {})",
    ].join("\n");
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const operation = definitionsAtPosition(at(code.indexOf("take(1)")));
    expect(operation[0]?.uri).toBe(toFileUri(model));
    expect(definitionsAtPosition(at(code.indexOf("take(tail")))).toEqual(
      operation,
    );
    expect(
      definitionsAtPosition(at(code.indexOf("tail(None")))[0]?.range.start,
    ).toEqual(doc.positionAt(code.indexOf("tail,")));
    for (const site of ["take(1)", "take(tail"]) {
      const prefix = code.slice(0, code.indexOf(site));
      const items = completionsAtPosition(project(prefix).at(prefix.length));
      expect(items.map((item) => item.label)).toEqual(["take"]);
    }
  });

  it("shows a resume continuation's operation result and answer type", () => {
    const code = [
      "trait Label",
      "  resume fn name(self) -> String",
      "pub fn main() -> i32",
      "  try",
      "    Label::name().byte_len()",
      "  Label::name(resume):",
      '    resume("card")',
    ].join("\n");
    const { at, analysis } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    expect(
      hoverAtPosition(at(code.lastIndexOf("resume")))?.contents,
    ).toMatchObject({
      value: expect.stringContaining("resume: fn(String) -> i32"),
    });
  });

  it("completes a loop binding in an unfinished condition and checks the surrounding code", () => {
    const source = [
      "/// 📁",
      "use std::fs::DirEntry",
      "fn scan(dir: Array<DirEntry>) -> i32",
      "  for entry in dir:",
      "    if entry.is_file and entry.is",
      '  "wrong result"',
      "fn other() -> bool = 42",
    ].join("\r\n");
    const { at, analysis, doc } = project(source);
    const cursor = source.lastIndexOf("entry.is") + "entry.is".length;
    expect(completionsAtPosition(at(cursor))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "is_dir", detail: "is_dir: bool" }),
        expect.objectContaining({ label: "is_file", detail: "is_file: bool" }),
      ]),
    );
    expect(
      analysis.diagnosticsByUri
        .get(uri)
        ?.map((d) => [d.code, doc.getText(d.range)]),
    ).toEqual([
      ["parse", "is"],
      ["type", '"wrong result"'],
      ["type", "42"],
    ]);
  });

  it("keeps imported members and later diagnostics across broken declarations and repairs", () => {
    const workspace = new Workspace();
    workspace.update(toFileUri(model), library);
    const valid = [
      "use src::model::Profile",
      "fn count() -> i32 = 1",
      "fn show(p: Profile) -> Optional<String> = p.nickname",
      "fn flag() -> bool = true",
    ].join("\n");
    workspace.update(uri, valid);
    expect(workspace.project(uri).diagnostics).toEqual([]);
    for (const broken of ["(", '"unfinished']) {
      const source = valid.replace("= 1", "= " + broken).replace("true", "42");
      workspace.update(uri, source);
      const analysis = workspace.project(uri);
      const doc = analysis.documents.get(entryPath)!;
      const position = doc.positionAt(source.indexOf("nickname") + 2);
      expect(completionsAtPosition({ analysis, uri, position })).toMatchObject([
        { label: "nickname" },
      ]);
      expect(analysis.diagnosticsByUri.get(uri)).toMatchObject([
        { code: "parse" },
        { code: "type", range: { start: { line: 3 } } },
      ]);
    }
    workspace.update(uri, valid);
    expect(workspace.project(uri).diagnostics).toEqual([]);
  });

  it("keeps hover and definition available while a member is being typed", () => {
    const code =
      "type Request = { query: { page?: i32 } }\nfn show(req: Request) = req.query.";
    const { at, analysis, doc } = project(code);
    const error = analysis.diagnostics[0];
    expect(error?.phase).toBe("parse");
    const cursor = at(code.lastIndexOf("query"));
    expect(hoverAtPosition(cursor)?.contents).toMatchObject({
      value: expect.stringContaining("query: { page?: i32 }"),
    });
    expect(definitionsAtPosition(cursor)[0]?.range.start).toEqual(
      doc.positionAt(code.indexOf("query")),
    );
    expect(
      completionsAtPosition(at(code.length)).map((item) => item.label),
    ).toContain("page");
    expect(analysis.diagnostics).toEqual([error]);
    expect(prepareRenameAtPosition(cursor)).toBeNull();
  });

  it("offers only visible element builders and their unsupplied attribute labels", () => {
    const start =
      "use src::model::Badge as Tile\nuse pkg::vx::{ Html, markup }\nfn card() -> Html = ";
    const items = (tail: string) => {
      const code = start + tail;
      return completionsAtPosition(project(code).at(code.length));
    };
    expect(
      items("<")
        .map((item) => item.label)
        .filter((name) => /^[A-Z]/.test(name)),
    ).toEqual(["Tile"]);
    expect(items('<Tile mood="ready" ').map((item) => item.label)).toEqual([
      "aria_label",
    ]);
    const suggested = items('<Tile mood="ready" aria-');
    expect(suggested).toMatchObject([
      { label: "aria-label", textEdit: { newText: "aria-label" } },
    ]);
    const code = start + '<Tile mood="ready" aria-label="label" />';
    const { analysis, at } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    expect(definitionsAtPosition(at(code.lastIndexOf("Tile")))[0]?.uri).toBe(
      toFileUri(model),
    );
    expect(
      hoverAtPosition(at(code.indexOf("aria-label")))?.contents,
    ).toMatchObject({
      value: expect.stringContaining("aria_label"),
    });
    expect(hoverAtPosition(at(code.indexOf("mood")))?.contents).toMatchObject({
      value: expect.stringContaining("mood: String"),
    });
  });

  it("resolves an imported provider and its re-exported tags without VX", () => {
    const start = [
      "mod drawing",
      "  pub obj Mark { size: i32 }",
      "  pub fn stamp({ radius: i32 }) -> Mark = Mark { size: radius }",
      "  @markup()",
      "  pub mod shapes",
      "    use super::Mark",
      "    pub use super::stamp as dot",
      "    pub fn child(value: String) -> Mark = Mark { size: 0 }",
      "    fn hidden() -> Mark = Mark { size: 1 }",
      "use self::drawing::shapes as symbols",
      "fn sketch() = ",
    ].join("\n");
    const labels = (tail: string) => {
      const code = start + tail;
      return completionsAtPosition(project(code).at(code.length)).map(
        (item) => item.label,
      );
    };
    expect(labels("<")).toEqual(["dot"]);
    expect(labels("<dot ")).toEqual(["radius"]);
    const code = start + "<dot radius={4} />";
    const { analysis, at, doc } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    const tag = at(code.lastIndexOf("dot"));
    expect(definitionsAtPosition(tag)[0]?.range.start).toEqual(
      doc.positionAt(code.indexOf("stamp")),
    );
    expect(hoverAtPosition(tag)?.contents).toMatchObject({
      value: expect.stringContaining("stamp"),
    });
    expect(
      definitionsAtPosition(at(code.lastIndexOf("radius")))[0]?.range.start,
    ).toEqual(doc.positionAt(code.indexOf("radius")));
  });

  it("offers document constructors and validates their head attributes", () => {
    const start = "use pkg::vx::all\nfn layout() -> Html = <html><head>";
    const labels = (tail: string) => {
      const code = start + tail;
      return completionsAtPosition(project(code).at(code.length)).map(
        (item) => item.label,
      );
    };
    expect(labels("<")).toEqual(
      expect.arrayContaining(["html", "head", "meta", "link", "title", "body"]),
    );
    expect(labels('<meta property="og:title" con')).toContain("content");
    expect(labels('<link rel="icon" ')).not.toContain("rel");
    const code =
      start + '<link rel="canonical" href="/" /></head><body /></html>';
    const { analysis, at } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    expect(hoverAtPosition(at(code.indexOf("link")))?.contents).toMatchObject({
      value: expect.stringContaining("fn link("),
    });
    expect(hoverAtPosition(at(code.indexOf("href")))?.contents).toMatchObject({
      value: expect.stringContaining("String"),
    });
    const bad = code.replace("href", "onclick");
    const issue = project(bad).analysis.diagnostics[0];
    expect(issue?.message).toContain("Unknown attribute onclick on <link>");
  });

  it("links an inferred component to its source and shows the markup result", () => {
    const code = [
      "use pkg::vx::all",
      "fn Article({ title: String }) = <h1>{title}</h1>",
      'fn page() -> Html = <Article title="Hello" />',
      'fn preview() -> Html = <Article title="Edit" />',
    ].join("\n");
    const { analysis, at } = project(code);
    expect(analysis.diagnostics).toEqual([]);
    expect(
      definitionsAtPosition(at(code.lastIndexOf("Article")))[0]?.range.start
        .line,
    ).toBe(1);
    expect(
      hoverAtPosition(at(code.indexOf("Article")))?.contents,
    ).toMatchObject({
      value: expect.stringContaining("Html"),
    });
  });

  it("rechecks callers when editing only a component body changes a posted type", () => {
    const workspace = new Workspace();
    const page = [
      "use pkg::vx::all",
      "fn Title() = <button on_click={() => messages::post<i32>(0)}>Read</button>",
      "fn home(count: i32) -> Html = <Title />",
      "pub fn main(): AppRuntime -> void",
      "  run(init: () => 0, update: (n, m: i32) => n + m, view: home)",
    ].join("\n");
    // Keep both the syntax header and all subsequent source offsets unchanged.
    workspace.update(uri, page);
    expect(workspace.project(uri).diagnostics).toEqual([]);
    workspace.update(uri, page.replace("messages::post<i32>", "messages::post<f64>"));
    expect(
      workspace.project(uri).diagnosticsByUri.get(uri)?.[0]?.message,
    ).toMatch(/Post<f64>/);
    workspace.update(uri, page);
    expect(workspace.project(uri).diagnostics).toEqual([]);
  });

  it("completes names inside unfinished markup, including nested tags and event expressions", () => {
    const start = [
      "use pkg::vx::all",
      "union Action",
      "  Select",
      "  Close",
      "obj Book { title: String }",
      "fn page(book: Book) -> Html",
      "  <main>",
      "    ",
    ].join("\n");
    const labels = (tail: string) => {
      const code = start + tail;
      return completionsAtPosition(project(code).at(code.length)).map(
        (item) => item.label,
      );
    };
    expect(labels("<but")).toEqual(["button"]);
    expect(labels("<button disabled={false} on_")).toEqual(
      expect.arrayContaining(["on_click", "on_keydown", "on_focus"]),
    );
    expect(
      labels("<button on_click={() => Action::Close {}} click_"),
    ).toContain("click_options");
    expect(labels("<button on_click={() => Action::").sort()).toEqual([
      "Close",
      "Select",
    ]);
    expect(labels("<h1>{book.")).toContain("title");
    expect(labels("<h1>{book.title}</")).toEqual(["h1"]);
    expect(labels("<h1>Reading</")).toEqual(["h1"]);
  });

  it("preserves callback argument completions while an unfinished call fails overload checking", () => {
    const code = [
      "fn visit(work: fn({ body: String }) -> void)",
      '  work({ body: "hello" })',
      "fn print(text: String) -> void = void",
      "fn main() -> void",
      "  visit() do(req: { body: String }):",
      "    print(req.b)",
    ].join("\n");
    const { at } = project(code);
    expect(
      completionsAtPosition(at(code.length - 1)).map((item) => item.label),
    ).toEqual(["body"]);
  });

  it("completes only the exports of an aliased package", () => {
    const code = "use src::geo as tools\npub fn main() -> i32\n  tools::";
    const analysis = analyzeProject({
      entryPath,
      openDocuments: new Map([
        [entryPath, code],
        [root + "/src/geo/pkg.voyd", "pub use self::probes::length as measure"],
        [
          root + "/src/geo/probes.voyd",
          "pub fn length() -> i32 = 3\npub fn extra() -> i32 = 9",
        ],
      ]),
    });
    const position = analysis.documents.get(entryPath)!.positionAt(code.length);
    const items = completionsAtPosition({ analysis, uri, position });
    expect(items.map((item) => item.label)).toEqual(["measure"]);
    expect(items[0]?.detail).toContain("fn length");
  });

  it("completes installed packages and their re-exports in partial and grouped imports", () => {
    const dir = root + "/node_modules/@voyd-lang/markdown/src";
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      dir + "/pkg.voyd",
      "pub use self::view::{markdown, parse as parse_frontmatter}",
    );
    writeFileSync(
      dir + "/view.voyd",
      "pub fn markdown() = void\npub fn parse() = void\npub fn parse_hidden() = void",
    );
    const items = (before: string, after = "", triggerCharacter?: string) =>
      completionsAtPosition({
        ...project(before + after).at(before.length),
        triggerCharacter,
      });
    expect(items("use pkg::mar")).toMatchObject([{ label: "markdown" }]);
    for (const head of [
      "use pkg::markdown::parse_fron",
      "use pkg::markdown::{ markdown, parse_fron",
      "pub use pkg::markdown::{\n  markdown as render,\n  parse_fron",
    ]) {
      expect(items(head, head.includes("{") ? " }" : "")).toMatchObject([
        {
          label: "parse_frontmatter",
          detail: expect.stringContaining("fn parse("),
        },
      ]);
    }
    expect(items("use pkg::markdown::{markdown,", "", ",")).toMatchObject([
      { label: "parse_frontmatter" },
    ]);
    expect(
      items("use src::{model::{", "}}", "{").map((item) => item.label),
    ).toContain("twice");
    expect(items("fn call() = other(1,", "", ",")).toEqual([]);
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
    const code =
      'union Event\n  Changed { id: i32 }\n  Closed\ntest "event"\n  assert(true)';
    const symbols = documentSymbols(project(code).analysis, uri);
    expect(symbols).toMatchObject([
      {
        name: "Event",
        children: [
          { name: "Changed", children: [{ name: "id" }] },
          { name: "Closed" },
        ],
      },
      { name: 'test "event"' },
    ]);
  });

  it("fixes the complete inferred export row including transitive capabilities", () => {
    const code = [
      "use src::model::Clock as Watch",
      "fn tick() -> i64 = Watch::now()",
      "pub fn main() -> i64",
      '  print("now")',
      "  tick() + tick()",
    ].join("\n");
    const { analysis, doc } = project(code);
    const diagnostics = analysis.diagnosticsByUri.get(uri)!;
    expect(diagnostics).toMatchObject([{ code: "effect" }]);
    const fixes = codeActions(analysis, {
      textDocument: { uri },
      range: diagnostics[0]!.range,
      context: { diagnostics, only: ["quickfix"] },
    });
    expect(fixes).toMatchObject([{ kind: "quickfix", diagnostics }]);
    const edited = TextDocument.applyEdits(doc, fixes[0]!.edit!.changes![uri]!);
    expect(edited).toBe(
      code.replace("main()", "main(): (output::Output, Watch)"),
    );
    expect(project(edited).analysis.diagnostics).toEqual([]);
  });

  it("adds all missing effects from the call or function name, scoped to each declaration", () => {
    const code = [
      "use src::model::{ Clock as Watch, Supply }",
      "fn generate_site() -> i64",
      '  print("now", to: stderr)',
      "  Watch::now() + Supply<i64>::take(0) + Watch::now()",
      "pub fn main(): (",
      "  Watch, // keep this alias",
      "  Supply<i32>,",
      ") -> i64 = generate_site()",
      "pub fn dev(): () -> i64 = generate_site()",
    ].join("\r\n");
    const { analysis, doc, at } = project(code);
    const diagnostics = analysis.diagnosticsByUri.get(uri)!;
    expect(diagnostics).toMatchObject([
      { code: "effect", message: expect.stringContaining("Stderr") },
      { code: "effect", message: expect.stringContaining("Stderr") },
    ]);
    const actions = (name: string, kind: string) => {
      const start = at(code.indexOf(name)).position;
      return codeActions(analysis, {
        textDocument: { uri },
        range: { start, end: start },
        context: { diagnostics: [], only: [kind] },
      });
    };
    const fixes = codeActions(analysis, {
      textDocument: { uri },
      range: diagnostics[0]!.range,
      context: { diagnostics: [diagnostics[0]!], only: ["quickfix"] },
    });
    expect(fixes).toMatchObject([
      {
        title: "Add missing effects to declaration",
        kind: "quickfix",
        diagnostics: [diagnostics[0]],
      },
    ]);
    expect(actions("main", "quickfix")).toEqual(fixes);
    expect(actions("main", "refactor")).toMatchObject([
      { kind: "refactor.rewrite", edit: fixes[0]!.edit },
    ]);
    expect(actions("main", "refactor.extract")).toEqual([]);
    const dev = actions("dev", "quickfix");
    expect(dev).toMatchObject([{ diagnostics: [diagnostics[1]] }]);
    const edited = TextDocument.applyEdits(doc, [
      ...fixes[0]!.edit!.changes![uri]!,
      ...dev[0]!.edit!.changes![uri]!,
    ]);
    expect(edited).toBe(
      code
        .replace(
          "Supply<i32>,",
          "Supply<i32>,\r\n  output::Stderr,\r\n  Supply<i64>,",
        )
        .replace("dev(): ()", "dev(): (output::Stderr, Watch, Supply<i64>)"),
    );
    const next = project(edited).analysis;
    expect(next.diagnostics).toEqual([]);
    expect(next.effectAdditions).toEqual([]);
  });

  it.each([
    ["Watch", "(Watch, output::Output)"],
    ["(Watch, open)", "(Watch, output::Output, open)"],
  ])("extends %s without replacing declared capabilities", (row, expected) => {
    const code = [
      "use src::model::Clock as Watch",
      "pub fn log(): " + row + ' -> void = print("hello")',
    ].join("\n");
    const { analysis, doc, at } = project(code);
    const start = at(code.indexOf("log")).position;
    const [action] = codeActions(analysis, {
      textDocument: { uri },
      range: { start, end: start },
      context: { diagnostics: [], only: ["quickfix"] },
    });
    const edited = TextDocument.applyEdits(doc, action!.edit!.changes![uri]!);
    expect(edited).toBe(code.replace(": " + row, ": " + expected));
    expect(project(edited).analysis.diagnostics).toEqual([]);
  });

  it("repairs the generic declaration when a caller exposes its invalid row", () => {
    const code = [
      "use src::model::Supply",
      "fn read<T>(): () -> T = Supply<T>::take(0)",
      "fn call() = read<i32>()",
    ].join("\n");
    const { analysis, doc } = project(code);
    const diagnostics = analysis.diagnosticsByUri.get(uri)!;
    const [action] = codeActions(analysis, {
      textDocument: { uri },
      range: diagnostics[0]!.range,
      context: { diagnostics, only: ["quickfix"] },
    });
    const edited = TextDocument.applyEdits(doc, action!.edit!.changes![uri]!);
    expect(edited).toBe(code.replace(": ()", ": (Supply<T>)"));
    expect(project(edited).analysis.diagnostics).toEqual([]);
  });

  it("annotates a multiline method after the outer parameters and excludes handled effects", () => {
    const code = [
      "use src::model::Clock",
      "obj Timer {}",
      "impl Timer",
      "  fn read(",
      "    self,",
      '    { message: String = "🪐)" }',
      "  ) -> i64",
      "    try",
      "      Clock::now()",
      "    Clock::now(tail):",
      "      tail(0i64)",
    ].join("\r\n");
    const { analysis, doc } = project(code);
    const cursor = doc.positionAt(code.indexOf("Clock::now"));
    const actions = (only: string[]) =>
      codeActions(analysis, {
        textDocument: { uri },
        range: { start: cursor, end: cursor },
        context: { diagnostics: [], only },
      });
    expect(actions(["quickfix"])).toEqual([]);
    expect(actions(["refactor.extract"])).toEqual([]);
    const [action] = actions(["refactor.rewrite"]);
    const edited = TextDocument.applyEdits(doc, action!.edit!.changes![uri]!);
    expect(edited).toBe(code.replace(") ->", "): () ->"));
    expect(project(edited).analysis.diagnostics).toEqual([]);
  });

  it("includes default effects only when the written row still permits existing callers", () => {
    const source =
      "use src::model::Clock\nfn read(at: i64 = Clock::now()) = at";
    const actions = (code: string) => {
      const { analysis, doc } = project(code);
      expect(analysis.diagnostics).toEqual([]);
      const start = doc.positionAt(code.indexOf("read"));
      return codeActions(analysis, {
        textDocument: { uri },
        range: { start, end: start },
        context: { diagnostics: [] },
      });
    };
    expect(actions(source)[0]?.edit?.changes?.[uri]).toMatchObject([
      { newText: ": (Clock)" },
    ]);
    expect(actions(source + "\nfn fixed(): () -> i64 = read(1i64)")).toEqual(
      [],
    );
  });

  it.each([
    ["fn run<T>(work: fn() -> T) = work()", "run<T>(work: fn() -> T)", "open"],
    [
      "use src::model::Supply\npub fn get<T>() -> T = Supply<T>::take(0)\nfn call() = get<i32>()",
      "get<T>()",
      "Supply<T>",
    ],
  ])("preserves abstract effects in %s", (code, signature, effects) => {
    const { analysis, doc } = project(code);
    const cursor = doc.positionAt(code.indexOf(signature));
    const [action] = codeActions(analysis, {
      textDocument: { uri },
      range: { start: cursor, end: cursor },
      context: { diagnostics: [] },
    });
    const edited = TextDocument.applyEdits(doc, action!.edit!.changes![uri]!);
    expect(edited).toBe(
      code.replace(signature, signature + ": (" + effects + ")"),
    );
    expect(project(edited).analysis.diagnostics).toEqual([]);
  });

  it("completes an unimported type in an unfinished signature and applies the import once", () => {
    const code = "//! Posts.\r\nfn load_posts() -> Result<Array<i32>, IoE";
    const { at, doc } = project(code);
    const items = completionsAtPosition(at(code.length));
    expect(items).toMatchObject([
      {
        label: "IoError",
        additionalTextEdits: [{ newText: "use std::fs::IoError\r\n" }],
      },
    ]);
    const [item] = items;
    const edited = TextDocument.applyEdits(doc, [
      ...item!.additionalTextEdits!,
      {
        range: {
          start: at(code.length - 3).position,
          end: at(code.length).position,
        },
        newText: item!.label,
      },
    ]);
    expect(edited).toBe(
      "//! Posts.\r\nuse std::fs::IoError\r\nfn load_posts() -> Result<Array<i32>, IoError",
    );
    expect(
      project(edited + ">\r\n  Ok { value: Array<i32>() }").analysis
        .diagnostics,
    ).toEqual([]);
    const visible = completionsAtPosition(project(edited).at(edited.length));
    expect(visible.map((item) => item.label)).toEqual(["IoError"]);
    expect(visible[0]?.additionalTextEdits).toBeUndefined();
  });

  it("fixes a missing generic argument across a function-wide diagnostic despite another error", () => {
    const code = [
      "use std::fs",
      "fn load_posts() -> Result<Array<i32>, IoError>",
      '  let dir = fs::read_dir("articles")?',
      "  let bad: String = 4",
      "  Ok { value: Array<i32>() }",
    ].join("\n");
    const { analysis, doc } = project(code);
    const diagnostics = analysis.diagnosticsByUri.get(uri)!;
    expect(diagnostics[0]?.message).toBe("Unknown type IoError");
    const fixes = codeActions(analysis, {
      textDocument: { uri },
      range: diagnostics[0]!.range,
      context: { only: ["quickfix"], diagnostics },
    });
    expect(fixes).toMatchObject([
      { title: "Import std::fs::IoError", kind: "quickfix", diagnostics },
    ]);
    const edited = TextDocument.applyEdits(doc, fixes[0]!.edit!.changes![uri]!);
    expect(edited).toBe("use std::fs::IoError\n" + code);
    expect(project(edited).analysis.diagnostics).toMatchObject([
      { message: "Expected String but found i32" },
    ]);
  });

  it("offers distinct import paths, collapsing overloads and respecting changes to sibling visibility", () => {
    const code = "fn example() = wri";
    const workspace = new Workspace();
    workspace.update(uri, code);
    const imports = () => {
      const analysis = workspace.project(uri);
      const position = analysis.documents
        .get(entryPath)!
        .positionAt(code.length);
      return completionsAtPosition({ analysis, uri, position })
        .filter((item) => item.label === "write")
        .map((item) => item.additionalTextEdits?.[0]?.newText);
    };
    const sibling = "fn write() = 1";
    workspace.update(toFileUri(model), "pub " + sibling);
    const first = workspace.project(uri);
    expect(imports().sort()).toEqual([
      "use std::fs::write\n",
      "use super::model::write\n",
    ]);
    workspace.update(toFileUri(model), sibling);
    const next = workspace.project(uri);
    expect(next.modules).toBe(first.modules);
    expect(next.readSource(model)).toBe(sibling);
    expect(first.readSource(model)).toBe("pub " + sibling);
    expect(imports()).toEqual(["use std::fs::write\n"]);
  });

  it("inserts a re-export in the inline module that uses it", () => {
    const code = "mod child\n  fn pass(e: JsonError) = e";
    const { analysis, doc } = project(code);
    const fixes = autoImportActions({
      analysis,
      documentUri: uri,
      diagnostics: analysis.diagnosticsByUri.get(uri)!,
    });
    expect(fixes).toMatchObject([{ title: "Import std::json::JsonError" }]);
    const source = TextDocument.applyEdits(doc, fixes[0]!.edit!.changes![uri]!);
    expect(source).toBe(
      code.replace("  fn", "  use std::json::JsonError\n  fn"),
    );
    expect(project(source).analysis.diagnostics).toEqual([]);
  });

  it("rejects an import that binds the namespace but leaves the call unresolved", () => {
    const { analysis } = project("fn read() = fs::missing()");
    expect(
      autoImportActions({
        analysis,
        documentUri: uri,
        diagnostics: analysis.diagnosticsByUri.get(uri)!,
      }),
    ).toEqual([]);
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
    expect(source).toBe(
      code.replace("pub fn", "use super::model::twice\r\npub fn"),
    );
    expect(project(source).analysis.diagnostics).toEqual([]);
  });

  it("keeps hover and definitions in independent bodies when a dependency breaks", () => {
    const workspace = new Workspace();
    const dependency = toFileUri(model);
    const source = [
      "use src::model::twice",
      "fn read() -> i32",
      "  let count = twice(21)",
      "  count",
    ].join("\n");
    workspace.update(uri, source);
    for (const broken of [
      "fn bad() -> Missing = 1",
      "obj Bad { value: Missing }",
      "fn bad() -> bool = 1",
    ]) {
      workspace.update(
        dependency,
        `${broken}\npub fn twice(n: i32) -> i32 = n * 2`,
      );
      const analysis = workspace.project(uri);
      expect(analysis.diagnosticsByUri.get(dependency)).toMatchObject([
        { range: { start: { line: 0 } } },
      ]);
      const doc = analysis.documents.get(entryPath)!;
      const at = (name: string) => ({
        analysis,
        uri,
        position: doc.positionAt(source.lastIndexOf(name)),
      });
      expect(hoverAtPosition(at("count"))?.contents).toMatchObject({
        value: expect.stringContaining("count: i32"),
      });
      expect(definitionsAtPosition(at("twice"))).toMatchObject([
        { uri: dependency, range: { start: { line: 1, character: 7 } } },
      ]);
    }
  });

  it("replaces errors across files when an unsaved export changes", () => {
    const workspace = new Workspace();
    const dependency = toFileUri(model);
    workspace.update(uri, "use src::model::value\nfn read() -> i32 = value()");
    const original = "pub fn value() -> i32 = 1";
    workspace.update(dependency, original);
    expect(workspace.project(uri).diagnostics).toEqual([]);

    workspace.update(
      dependency,
      "fn value() -> Missing = 1\nfn other() -> bool = 2",
    );
    const errors = workspace.project(uri).diagnosticsByUri;
    expect(errors.get(uri)).toContainEqual(
      expect.objectContaining({
        code: "resolve",
        message: expect.stringContaining("src::model::value"),
      }),
    );
    expect(errors.get(dependency)).toMatchObject([
      { code: "resolve", range: { start: { line: 0 } } },
      { code: "type", range: { start: { line: 1 } } },
    ]);

    workspace.update(dependency, "fn value() -> = 1\nfn other() -> = 2");
    const syntax = workspace.project(uri).diagnosticsByUri;
    expect(syntax.has(uri)).toBe(false);
    expect(syntax.get(dependency)).toMatchObject([
      { code: "parse", range: { start: { line: 0 } } },
      { code: "parse", range: { start: { line: 1 } } },
    ]);
    workspace.update(dependency, original);
    expect(workspace.project(uri).diagnosticsByUri.size).toBe(0);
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
    expect(
      workspace.project(main).diagnosticsByUri.get(main)?.[0]?.message,
    ).toContain("bool");
    workspace.close(toFileUri(module));
    expect(workspace.project(main).diagnostics).toEqual([]);
    writeFileSync(module, "pub fn value() -> i32 = false");
    workspace.invalidate();
    expect(
      workspace.project(main).diagnosticsByUri.has(toFileUri(module)),
    ).toBe(true);
  });

  it("releases a disk root when its last requesting buffer closes", () => {
    const workspace = new Workspace();
    const dir = root + "/shared/src";
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      dir + "/main.voyd",
      "use src::a::one\nuse src::b::two\nfn add() = one() + two()",
    );
    const a = toFileUri(dir + "/a.voyd");
    const b = toFileUri(dir + "/b.voyd");
    const one = "pub fn one() -> i32 = 1";
    const two = "pub fn two() -> i32 = 2";
    writeFileSync(dir + "/a.voyd", one);
    workspace.update(uri, "fn other() = 1");
    workspace.update(a, one);
    workspace.update(b, two);
    const first = workspace.project(a);
    expect(first.diagnostics).toEqual([]);
    expect(workspace.project(b)).toBe(first);
    workspace.close(a);
    expect(workspace.project(b).modules).toBe(first.modules);
    workspace.close(b);
    workspace.update(b, two);
    expect(workspace.project(b).modules).not.toBe(first.modules);
  });

  it("adopts only an exact preview and revalidates missing sources", () => {
    const workspace = new Workspace();
    const file = root + "/preview/src/user.voyd";
    const main = toFileUri(file);
    const helper = toFileUri(root + "/preview/src/util.voyd");
    const source =
      "use src::util::key\nfn find(user: String) -> String = key(user)";
    const dependency = "pub fn key(id: String) -> String = id";
    workspace.update(main, source);
    expect(workspace.project(main).diagnostics.length).toBeGreaterThan(0);
    workspace.update(helper, dependency);
    const first = workspace.project(main);
    expect(first.diagnostics).toEqual([]);
    const renamed = source.replaceAll("user", "user_id");
    const preview = first.withSources(new Map([[file, renamed]]));
    expect(workspace.project(main)).toBe(first);
    workspace.update(main, renamed);
    const accepted = workspace.project(main);
    expect(accepted.modules).toBe(preview.modules);
    expect(first.documents.get(file)?.getText()).toBe(source);
    accepted.withSources(new Map([[file, source]]));
    workspace.update(main, source);
    workspace.update(helper, dependency.replace("= id", "= false"));
    expect(workspace.project(main).diagnosticsByUri.has(helper)).toBe(true);
    workspace.close(helper);
    expect(workspace.project(main).diagnosticsByUri.has(main)).toBe(true);
  });

  it("rechecks package roots before reusing an unchanged importer", () => {
    const dir = root + "/relocated";
    const main = toFileUri(dir + "/src/main.voyd");
    const workspace = new Workspace();
    workspace.update(
      main,
      "use pkg::counter::count\nfn read() -> i32 = count()",
    );
    expect(workspace.project(main).diagnostics.length).toBeGreaterThan(0);
    for (const name of ["one", "two"]) {
      const folder = dir + "/" + name + "/counter";
      mkdirSync(folder, { recursive: true });
      const path = folder + "/pkg.voyd";
      writeFileSync(path, "pub fn count() -> i32 = 42");
      writeFileSync(
        dir + "/package.json",
        JSON.stringify({ voyd: { packageDirectories: [name] } }),
      );
      workspace.invalidate();
      const current = workspace.project(main);
      expect(current.diagnostics).toEqual([]);
      expect(current.documents.has(path)).toBe(true);
      expect(current.isEditable(path)).toBe(false);
    }
  });

  it("recomputes navigation, rename and completion on Unicode edits and incomplete calls", () => {
    const workspace = new Workspace();
    workspace.update(toFileUri(model), library);
    const initial = [
      "/// 🪐",
      "obj Counter { total: i32 }",
      "impl Counter",
      "  fn read(self) -> Counter = self",
      "pub fn main() -> i32",
      "  let read = Counter { total: 4 }",
      "  read.read().read().total",
    ].join("\r\n");
    for (const source of [
      initial,
      initial.replace("4", "7"),
      initial.replace("🪐", "🪐 café"),
      initial.slice(0, -5),
      initial,
    ]) {
      workspace.update(uri, source);
      const analysis = workspace.project(uri);
      const fresh = project(source);
      const doc = analysis.documents.get(entryPath)!;
      const cursor = (offset: number) => ({
        analysis,
        uri,
        position: doc.positionAt(offset),
      });
      const call = source.lastIndexOf("read()");
      const member = source.lastIndexOf(".") + 1;
      expect(analysis.diagnosticsByUri).toEqual(
        fresh.analysis.diagnosticsByUri,
      );
      expect(hoverAtPosition(cursor(call))).toEqual(
        hoverAtPosition(fresh.at(call)),
      );
      expect(definitionsAtPosition(cursor(call))).toEqual(
        definitionsAtPosition(fresh.at(call)),
      );
      expect(completionsAtPosition(cursor(member))).toEqual(
        completionsAtPosition(fresh.at(member)),
      );
      if (source.endsWith(".")) {
        expect(analysis.diagnostics.length).toBeGreaterThan(0);
        expect(
          completionsAtPosition(cursor(member)).map((item) => item.label),
        ).toContain("total");
        continue;
      }
      expect(analysis.diagnostics).toEqual([]);
      expect(definitionsAtPosition(cursor(call))[0]?.range.start).toEqual(
        doc.positionAt(source.indexOf("read(")),
      );
      const changes = renameAtPosition({ ...cursor(call), newName: "load" });
      expect(changes).toEqual(
        renameAtPosition({ ...fresh.at(call), newName: "load" }),
      );
      expect(changes?.changes?.[uri]).toHaveLength(3);
      expect(
        renameAtPosition({ ...cursor(member), newName: "amount" })?.changes?.[
          uri
        ],
      ).toHaveLength(3);
    }
  });

  it("targets a mutable callback name and the selected library parameter", () => {
    const source = [
      "pub fn main() -> i32",
      "  let value = Ref(4)",
      "  value.update() do(~count):",
      "    count += 2",
      '  "a".slice(bytes: 0, len: 1).byte_len() + value.get()',
    ].join("\n");
    const { analysis, at, doc } = project(source);
    expect(analysis.diagnostics).toEqual([]);
    const local = at(source.lastIndexOf("count"));
    expect(definitionsAtPosition(local)[0]?.range.start).toEqual(
      doc.positionAt(source.indexOf("count")),
    );
    expect(
      renameAtPosition({ ...local, newName: "next" })?.changes?.[uri],
    ).toHaveLength(2);
    const label = at(source.indexOf("bytes:"));
    expect(definitionsAtPosition(label)[0]?.uri).toMatch(/^voyd-library:/);
    expect(hoverAtPosition(label)?.contents).toMatchObject({
      value: expect.stringContaining("bytes: i32"),
    });
    expect(prepareRenameAtPosition(label)).toBeNull();
    for (const value of ["1", "missing", "2"]) {
      const code =
        source.replaceAll("count", "counter") + "\nfn size() -> i32 = " + value;
      const next = analysis.withSources(new Map([[entryPath, code]]));
      expect(next.diagnostics.length > 0).toBe(value === "missing");
      const cursor = {
        analysis: next,
        uri,
        position: next.documents
          .get(entryPath)!
          .positionAt(code.indexOf("bytes:")),
      };
      expect(definitionsAtPosition(cursor)).toEqual(
        definitionsAtPosition(label),
      );
      expect(hoverAtPosition(cursor)?.contents).toMatchObject({
        value: expect.stringContaining("bytes: i32"),
      });
    }
  });

  it("limits pattern bindings to one branch and resolves short variants and explicit labels", () => {
    const source = [
      "use src::model::Stage",
      "fn build({ count: i32 }) -> Stage = Stage::Sent { amount: count }",
      "pub fn main() -> i32",
      "  let stage = build(count: 4)",
      "  if stage is Sent:",
      "    match stage",
      "      Sent { amount: n }: n",
      "  else:",
      "    0",
    ].join("\n");
    const { analysis, at, doc } = project(source);
    expect(analysis.diagnostics).toEqual([]);
    const definition = (offset: number) =>
      definitionsAtPosition(at(offset))[0]?.range.start;
    expect(definition(source.lastIndexOf("count"))).toEqual(
      doc.positionAt(source.indexOf("count")),
    );
    for (const offset of [source.indexOf("Sent:"), source.lastIndexOf("Sent")])
      expect(definition(offset)).toEqual({ line: 2, character: 2 });
    expect(definition(source.lastIndexOf("amount"))).toEqual(
      definition(source.indexOf("amount")),
    );
    expect(definition(source.indexOf("amount"))).toEqual({
      line: 2,
      character: 9,
    });
    const binding = analysis.definitions.find(
      (d) => d.name === "n" && d.span.file === entryPath,
    )!;
    expect(source.slice(binding.scope.start, binding.scope.end)).toBe("n");
  });

  it("uses the importing application when a package in the same directory omits the module", () => {
    const workspace = new Workspace();
    const dir = root + "/app/src";
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + "/pkg.voyd", "pub fn local() -> i32 = 3");
    const main = toFileUri(dir + "/main.voyd");
    const model = toFileUri(dir + "/model.voyd");
    workspace.update(
      main,
      "use src::model::scale\npub fn main() -> i32 = scale()",
    );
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
