import { describe, expect, it } from "vitest";
import { analyze } from "../../../analysis.js";
import type { Analysis, CompileOptions } from "../../../api.js";
import { link } from "../index.js";

describe("module graph", () => {
  it("keeps overload and variant identity through cyclic facades and local renames", () => {
    const { entry, api } = build({
      "pkg.voyd": `pub use self::a::{ State, select }
use State::Ready as Go
type Alias = State
use Alias::Ready as Begin
use self::b::Work
pub type Job = Work`,
      "a.voyd": `pub use src::b::all
pub fn select(x: i32) = x`,
      "b.voyd": `pub use src::a::all
pub fn select(x: String) = x
pub object Work {}
pub union State
  Ready
  Busy`,
    });
    const overloads = entry.lookup("select");
    expect(overloads).toHaveLength(2);
    expect(overloads.every(({ decl }) => api.has(decl))).toBe(true);
    const [variant] = entry.lookup("Go");
    expect(variant.id).toBe("src::b::State::Ready");
    expect(variant.owner).toBe(entry.lookup("State")[0]);
    expect(entry.lookup("Begin")[0]).toBe(variant);
    expect(api.has(variant.decl)).toBe(true);
    expect(api.has(entry.lookup("Work")[0].decl)).toBe(true);
  });

  it("indexes definition tokens, aliases, and bound exports at their source spans", () => {
    const { analysis, entry } = build({
      "pkg.voyd":
        "pub use self::ui as components\npub use self::ui::Card as Box",
      "ui.voyd": `/// A compact view.
pub object Card { pub title: String }
impl Card
  pub fn empty() -> Card
    Card { title: "" }`,
    });
    const card = entry.lookup("Box")[0].decl;
    const token = card.nameSpan!;
    expect(analysis.exports?.src).toEqual([
      expect.objectContaining({ name: "components", module: "src::ui" }),
      { name: "Box", definition: card.span },
    ]);
    expect(analysis.imports).toContainEqual({
      name: "Box",
      definition: token,
      scope: entry.ast.span,
    });
    expect(analysis.imports).toContainEqual(
      expect.objectContaining({
        name: "components",
        module: "src::ui",
        scope: entry.ast.span,
      }),
    );
    const aliases = analysis.references.filter(
      ({ definition }) => definition === token,
    );
    expect(
      aliases
        .map(({ span }) => entry.source.slice(span.start, span.end))
        .sort(),
    ).toEqual(["Box", "Card"]);
    expect(analysis.definitions).toContainEqual(
      expect.objectContaining({
        span: token,
        doc: "A compact view.",
      }),
    );
    expect(analysis.definitions).toContainEqual(
      expect.objectContaining({
        kind: "method",
        owner: "Card",
        name: "empty",
        static: true,
      }),
    );
  });

  it("keeps generic argument spans out of variant and owner navigation", () => {
    const source = `#!no_prelude
pub union Stage<T>
  Sent { msg: T }
fn display(input: Stage::Sent<i32>) -> i32
  input.msg`;
    const { references, diagnostics } = analyze({
      entryPath: "pkg.voyd",
      source,
    });
    expect(diagnostics).toEqual([]);
    for (const name of ["Stage", "Sent"]) {
      const ref = references.find(
        ({ definition }) => definition.start === source.indexOf(name),
      );
      expect(ref?.span.start).toBe(source.lastIndexOf(name));
      expect(ref?.span.end).toBe(source.lastIndexOf(name) + name.length);
    }
  });

  it("links initializer reads through callback slots to the selected dispatch target", () => {
    const check = (receiver: string, body: string) =>
      analyze({
        entryPath: "pkg.voyd",
        source: `#!no_prelude
trait Value
  fn read(self) -> i32
object Direct {}
object BackEdge {}
impl Value for Direct
  fn read(self) -> i32
    1
impl Value for BackEdge
  fn read(self) -> i32
    seed
fn get(item: Value) -> i32
  item.read()
fn apply(work: fn() -> i32) -> i32
  ${body}
let seed: i32 = apply(() => get(${receiver} {}))
pub fn main() -> i32
  get(BackEdge {})`,
      });
    const direct = check("Direct", "work()");
    expect(direct.diagnostics).toEqual([]);
    expect(
      direct.view?.functions.some(({ body }) => body.kind === "call"),
    ).toBe(true);
    expect(check("BackEdge", "1").diagnostics).toEqual([]);
    expect(check("BackEdge", "work()").diagnostics).toEqual([
      expect.objectContaining({
        code: "resolve",
        message: expect.stringMatching(/Cyclic module initialization.*seed/),
      }),
    ]);
  });

  it("never caches import results or grants package source trusted privileges", () => {
    const files: Record<string, string> = {
      "pkg.voyd": "use pkg::math::scale",
      "deps/pkg.voyd": "pub use self::core::scale",
      "deps/core.voyd": "pub fn scale(x: i32) = x",
    };
    const options: CompileOptions = {
      entryPath: "pkg.voyd",
      parseCache: new Map(),
      packages: { math: "deps" },
    };
    const first = build(files, options);
    const before = first.entry.lookup("scale")[0];
    expect(before.module.trusted).toBe(false);
    files["deps/core.voyd"] = "pub fn scale(x: i32) = x * 3";
    const second = build(files, options);
    expect(second.entry.ast).toBe(first.entry.ast);
    const after = second.entry.lookup("scale")[0];
    expect(after.id).toBe(before.id);
    expect(after.decl).not.toBe(before.decl);
    files["deps/core/pkg.voyd"] = "";
    expect(() => build(files, options)).toThrow(/Ambiguous module/);
  });

  it("settles pending re-exports before probing same-named files", () => {
    for (const selected of ["Version", "all"]) {
      const { entry, modules } = build(
        {
          "main.voyd": "use src::Version",
          "pkg.voyd": "pub use self::version::" + selected,
          "version.voyd": "pub object Version {}",
          "Version.voyd": "pub object Other {}",
        },
        { entryPath: "main.voyd" },
      );
      expect(entry.lookup("Version")[0].id).toBe("src::version::Version");
      expect(modules.map((m) => m.name)).not.toContain("src::Version");
    }
  });

  it("loads direct qualified references and restricts physical lookups to identifiers", () => {
    const files = {
      "pkg.voyd": "pub fn size() = src::layout::width()",
      "layout.voyd": "pub fn width() = 10",
    };
    const { modules } = build(files);
    expect(modules.map((m) => m.name)).toEqual(["src", "src::layout"]);
    const reads: string[] = [];
    expect(() =>
      build(
        { "pkg.voyd": "use src::'../private'" },
        {
          entryPath: "pkg.voyd",
          source: "use src::'../private'",
          readFile: (path) => {
            reads.push(path);
            return undefined;
          },
        },
      ),
    ).toThrow(/Cannot resolve/);
    expect(reads).toEqual([]);
  });
});

function build(files: Record<string, string>, options?: CompileOptions) {
  const analysis: Analysis = {
    definitions: [],
    references: [],
    modules: {},
    diagnostics: [],
  };
  const result = link(
    { entryPath: "pkg.voyd", readFile: (file) => files[file], ...options },
    analysis,
  );
  return { analysis, ...result };
}
