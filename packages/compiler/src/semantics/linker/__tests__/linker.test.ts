import { describe, expect, it } from "vitest";
import { analyze } from "../../../analysis.js";
import type { Analysis, CompileOptions } from "../../../api.js";
import { selectReachable } from "../../reachable.js";
import { typeParameters, Types } from "../../types.js";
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

  it("keeps the defining variant and resolves forwarded parameters in the alias module", () => {
    const program = build({
      "pkg.voyd": `pub use self::api::{ Readings, Payload, Sample, Wrapped }
object Box<T> { other: T }
type Local<U> = Wrapped<U>
use Readings::Empty as Missing`,
      "api.voyd": `use src::model::View
object Box<T> { value: T }
pub type Wrapped<T> = View<Box<T>>
pub type Readings = View<i32>
pub use Wrapped::Data as Payload
pub use Readings::Data as Sample`,
      "model.voyd": `pub union View<T>
  Data { n: T }
  Empty`,
    });
    const { entry } = program;
    const types = new Types(program);
    const ref = (name: string) => entry.lookup(name)[0]!;
    const data = ref("src::model::View::Data");
    const sample = ref("Sample");
    expect(sample.decl).toBe(data.decl);
    expect(sample.module).toBe(data.module);
    expect(typeParameters(sample).generics).toHaveLength(0);
    expect(typeParameters(ref("Payload")).module.name).toBe("src::api");
    const at = entry.ast.span;
    const i32 = types.get("i32");
    expect(types.instantiate(sample, [], at)).toBe(
      types.instantiate(data, [i32], at),
    );
    expect(types.instantiate(ref("Missing"), [], at).id).toBe(
      "src::model::View::Empty<i32>",
    );
    const payload = types.instantiate(ref("Payload"), [i32], at);
    expect(payload.id).toBe("src::model::View::Data<src::api::Box<i32>>");
    expect(types.instantiate(ref("Local::Data"), [i32], at)).toBe(payload);
    expect(() => types.instantiate(sample, [types.get("String")], at)).toThrow(
      /Readings requires 0 type arguments/,
    );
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
    const live = selectReachable(direct.view!).functions;
    // The dynamic call selects either implementation. BackEdge reads seed,
    // whose initializer reaches a closure and the Direct implementation.
    expect(live.filter((fn) => fn.debugName === "src::read")).toHaveLength(2);
    expect(live.some((fn) => fn.debugName === "src::apply")).toBe(true);
    expect(live.some((fn) => fn.body.kind === "call")).toBe(true);
    expect(check("BackEdge", "1").diagnostics).toEqual([]);
    expect(check("BackEdge", "work()").diagnostics).toEqual([
      expect.objectContaining({
        code: "resolve",
        message: expect.stringMatching(/Cyclic module initialization.*seed/),
      }),
    ]);
  });

  it("keeps specialized operation owners across explicit imports without leaking them through module wildcards", () => {
    const program = build({
      "pkg.voyd": `use self::ports::all
use self::ports::fetch as read_number
use self::ports::message as read_text
use Numbers::all`,
      "ports/pkg.voyd": `use self::traits::Read
type Source<T> = Read<T>
pub type Numbers = Source<i32>
type Text = Source<String>
pub use Numbers::read as fetch
pub use Text::read as message
pub use Numbers::read as lookup
pub fn lookup(flag: bool) = flag`,
      "ports/traits.voyd": `pub trait Read<T>
  fn read(self) -> T
  fn read(self, offset: i32) -> T
  fn build() -> i32`,
    });
    const { entry } = program;
    const types = new Types(program);
    const numbers = entry.lookup("read_number");
    const text = entry.lookup("read_text");
    expect(numbers).toHaveLength(2);
    expect(entry.lookup("read")).toEqual(numbers);
    expect(text.map((ref) => ref.decl)).toEqual(numbers.map((ref) => ref.decl));
    const owner = (name: string) =>
      types.instantiate(entry.lookup(name)[0].owner!, [], entry.ast.span);
    expect(owner("read_number").id).toBe("src::ports::traits::Read<i32>");
    expect(owner("read_text").id).toBe("src::ports::traits::Read<String>");
    expect(entry.lookup("lookup")).toHaveLength(1);
    expect(entry.lookup("lookup")[0].owner).toBeUndefined();
    for (const hidden of [
      "fetch",
      "message",
      "build",
      "Read",
      "Text",
      "src::ports::Text::read",
      "src::ports::traits::Read::read",
    ]) {
      expect(entry.lookup(hidden)).toEqual([]);
    }
  });

  it("resolves a forwarded namespace at the argument site and tracks its public receiver", () => {
    const { entry, api } = build({
      "pkg.voyd": `use self::aliases::Forward
use self::model::{ Read, Sensor }
pub type NumberSource = Forward<Read<i32>>
pub type Meter = Forward<Sensor>
use NumberSource::all`,
      "aliases.voyd": `trait T
  fn hidden(self) -> i32
type Second<A, T> = T
pub type Forward<U> = Second<String, U>`,
      "model.voyd": `pub trait Read<T>
  fn read(self) -> T
pub object Sensor {}`,
    });
    expect(entry.lookup("read")[0].owner).toBe(entry.lookup("NumberSource")[0]);
    expect(entry.lookup("hidden")).toEqual([]);
    expect(entry.lookup("NumberSource::hidden")).toEqual([]);
    expect(entry.lookup("Forward::hidden")).toEqual([]);
    expect(api.has(entry.lookup("Sensor")[0].decl)).toBe(true);
  });

  it("uses the same operation boundary for prelude and explicit module wildcards", () => {
    const { entry } = build(
      { "pkg.voyd": "use NumberSource::read as fetch" },
      {
        entryPath: "pkg.voyd",
        std: {
          "std::prelude": `pub trait Read<T>
  fn read(self) -> T
pub type NumberSource = Read<i32>
pub use NumberSource::read`,
        },
      },
    );
    expect(entry.lookup("read")).toEqual([]);
    expect(entry.lookup("fetch")[0].owner).toBe(
      entry.lookup("NumberSource")[0],
    );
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

  it("reuses syntax while inferring fresh declaration types after a dependency edit", () => {
    const parseCache = new Map();
    const source = `#!no_prelude
use self::leaf::value
/// Return the current value.
pub fn relay() = id(value())
fn id<T>(input: T) = input
pub fn other() = id(false)
let original = relay()`;
    const build = (value: string) => {
      const result = analyze({
        entryPath: "pkg.voyd",
        source,
        parseCache,
        readFile: (path) =>
          path === "leaf.voyd"
            ? "#!no_prelude\npub fn value() = " + value
            : undefined,
      });
      expect(result.diagnostics).toEqual([]);
      return result;
    };
    const first = build("42");
    const second = build("false");
    expect(second.modules["pkg.voyd"]).toBe(first.modules["pkg.voyd"]);
    for (const [analysis, type] of [
      [first, "i32"],
      [second, "bool"],
    ] as const) {
      const named = (name: string) =>
        analysis.definitions.filter((d) => d.name === name);
      expect(named("relay")).toMatchObject([
        {
          signature: "pub fn relay() -> " + type,
          doc: "Return the current value.",
          type,
        },
      ]);
      expect(named("original")).toMatchObject([{ type }]);
      expect(named("id")).toMatchObject([
        { signature: "fn id<T>(input: T) -> T" },
      ]);
      expect(named("input")).toMatchObject([{ type: "T" }]);
    }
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

describe("checked module reachability", () => {
  it("retains public adapter contracts without picking a Wasm overload", () => {
    const checked = analyze({
      entryPath: "pkg.voyd",
      source: `#!no_prelude
@external(id: "example:numbers/convert@1")
pub fn convert(n: i32) -> i32
pub fn convert(n: i64) -> i64 = n
@external(id: "example:numbers/convert@1")
fn private_op(n: i32) -> i32`,
    });
    expect(checked.diagnostics).toEqual([]);
    const view = selectReachable(checked.view!);
    expect(view.functions).toMatchObject([
      {
        debugName: "src::convert",
        exportedExternal: true,
        exportNames: [],
        params: ["i32"],
      },
    ]);
  });

  it("retains test helpers only for selected tests while still checking unused code", () => {
    const source = `#!no_prelude
fn test_only() -> i32
  1
pub test "":
  test_only()
fn recurse(n: i32) -> i32
  if n == 0 then: 42 else: recurse(n - 1)
pub fn main() -> i32
  recurse(1)`;
    for (const includeTests of [false, true]) {
      const checked = analyze({ entryPath: "pkg.voyd", source, includeTests });
      expect(checked.diagnostics).toEqual([]);
      const view = checked.view!;
      expect(view.functions.some((fn) => fn.debugName === "src::recurse")).toBe(
        true,
      );
      expect(
        view.functions.some((fn) => fn.debugName === "src::test_only"),
      ).toBe(includeTests);
      expect(view.tests.map((test) => test.title)).toEqual(
        includeTests ? [""] : [],
      );
      const entries = view.functions.flatMap((fn) => fn.exportNames);
      expect(entries.sort()).toEqual(
        ["main", ...view.tests.map((test) => test.entryName)].sort(),
      );
    }
    const invalid = analyze({
      entryPath: "pkg.voyd",
      source: source + "\nfn unused() -> i32 = false",
    });
    expect(invalid.diagnostics[0]?.phase).toBe("type");
  });

  it("retains host type witnesses and their callees without changing the checked graph", () => {
    const checked = analyze({
      entryPath: "pkg.voyd",
      source: `use std::traits::Hasher
use std::data::{ CustomDto, CustomDtoError }
/// A key exported without its private representation.
pub object Key { id: i32 }
fn raw(key: Key) -> i32
  key.id
impl Eq<Key> for Key
  fn eq(self, { other: Key }) -> bool
    raw(self) == raw(other)
impl Hash<Key> for Key
  fn hash(self, { into: Hasher }) -> void
    into.write(bytes: [raw(self)])
impl CustomDto<Key, i32> for Key
  fn write(value: Key) -> i32
    raw(value)
  fn read(value: i32) -> Result<Key, CustomDtoError>
    Ok { value: Key { id: value } }`,
    });
    expect(checked.diagnostics).toEqual([]);
    const { functions, types, tests } = checked.view!;
    const input = {
      types,
      tests,
      functions: [...functions, { ...functions[0], id: "unreferenced" }],
    };
    Object.freeze(input.functions);
    const selected = selectReachable(input);
    expect(selected.types).toBe(types);
    const key = selected.types["src::Key"];
    expect(key.doc).toContain("private representation");
    const ids = selected.functions.map((fn) => fn.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        key.equality,
        key.hash,
        key.custom?.read,
        key.custom?.write,
      ]),
    );
    expect(selected.functions.some((fn) => fn.debugName === "src::raw")).toBe(
      true,
    );
    expect(ids).not.toContain("unreferenced");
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
