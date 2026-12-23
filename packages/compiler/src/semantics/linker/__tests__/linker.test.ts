import { describe, expect, it } from "vitest";
import type { Analysis, CompileOptions } from "../../../api.js";
import { link } from "../index.js";

describe("module graph", () => {
  it("keeps overload and variant identity through cyclic facades and local renames", () => {
    const { entry, api } = build({
      "pkg.voyd": `pub use self::a::{ State, select }
use State::Ready as Go
type Alias = State
use Alias::Ready as Begin`,
      "a.voyd": `pub use src::b::all
pub fn select(x: i32) = x`,
      "b.voyd": `pub use src::a::all
pub fn select(x: String) = x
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
  });

  it("indexes definition tokens, aliases, and bound exports at their source spans", () => {
    const { analysis, entry } = build({
      "pkg.voyd": "pub use self::ui as components\npub use self::ui::Card as Box",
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
    expect(analysis.imports).toContainEqual({ name: "Box", definition: token, scope: entry.ast.span });
    const aliases = analysis.references.filter(({ definition }) => definition === token);
    expect(aliases.map(({ span }) => entry.source.slice(span.start, span.end)).sort())
      .toEqual(["Box", "Card"]);
    expect(analysis.definitions).toContainEqual(expect.objectContaining({
      span: token, doc: "A compact view.",
    }));
    expect(analysis.definitions).toContainEqual(expect.objectContaining({
      kind: "method", owner: "Card", name: "empty", static: true,
    }));
  });

  it("never caches import results or grants package source trusted privileges", () => {
    const files: Record<string, string> = {
      "pkg.voyd": "use pkg::math::scale",
      "deps/pkg.voyd": "pub use self::core::scale",
      "deps/core.voyd": "pub fn scale(x: i32) = x",
    };
    const options: CompileOptions = {
      entryPath: "pkg.voyd", parseCache: new Map(), packages: { math: "deps" },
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

  it("loads direct qualified references and restricts physical lookups to identifiers", () => {
    const files = {
      "pkg.voyd": "pub fn size() = src::layout::width()",
      "layout.voyd": "pub fn width() = 10",
    };
    const { modules } = build(files);
    expect(modules.map((m) => m.name)).toEqual(["src", "src::layout"]);
    const reads: string[] = [];
    expect(() => build({ "pkg.voyd": "use src::'../private'" }, {
      entryPath: "pkg.voyd", source: "use src::'../private'",
      readFile: (path) => { reads.push(path); return undefined; },
    })).toThrow(/Cannot resolve/);
    expect(reads).toEqual([]);
  });
});

function build(files: Record<string, string>, options?: CompileOptions) {
  const analysis: Analysis = { definitions: [], references: [], modules: {}, diagnostics: [] };
  const result = link({ entryPath: "pkg.voyd", readFile: (file) => files[file], ...options }, analysis);
  return { analysis, ...result };
}
