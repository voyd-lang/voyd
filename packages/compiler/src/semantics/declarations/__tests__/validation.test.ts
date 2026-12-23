import { describe, expect, it } from "vitest";
import type { Analysis, CompileOptions } from "../../../api.js";
import { World } from "../../check.js";
import { validateDeclarations } from "../../declarations.js";
import { link } from "../../linker/index.js";
import { byName } from "../../types.js";

// Stop before checking bodies. This exercises the symbolic catalog, the
// obligations it leaves on Types, and its original declaration spans.
function linkedWorld(source: string, extra: Partial<CompileOptions> = {}) {
  const analysis: Analysis = {
    modules: {},
    definitions: [],
    references: [],
    diagnostics: [],
  };
  const options = { ...extra, entryPath: "src/main.voyd", source };
  return new World({ program: link(options, analysis), analysis, options });
}

describe("declaration validation", () => {
  it("solves receiver and trait arguments in a shared substitution", () => {
    const world = linkedWorld(`object Pair<T, U> { a: T, b: U }
trait Read<T>
  fn read(self) -> i32
impl<T> Read<T> for Pair<T, i32>
  fn read(self) -> i32 = 1
impl<U> Read<i32> for Pair<String, U>
  fn read(self) -> i32 = 2`);
    validateDeclarations(world);
    const { types, program } = world;
    const receiver = types.instantiate(
      byName(program.entry, "Pair")!,
      [types.get("String"), types.get("i32")],
      program.entry.ast.span,
    );
    const args = world.catalog.impls.map(
      (impl) => world.catalog.match(impl, receiver)?.trait?.args[0]?.id,
    );
    expect(args).toEqual(["String", "i32"]);
    expect(world.functions).toEqual([]);
  });

  it.each(["Choice<i32, String>", "Box<String>"])(
    "follows permutations and coalescing of alternatives in %s",
    (target) => {
      const world = linkedWorld(`object Box<T> { x: T }
type Choice<T, U> = Box<T> | Box<U>
trait Read<T>
  fn read(self) -> i32
impl<T, U> Read<T> for Choice<T, U>
  fn read(self) -> i32 = 1
impl Read<String> for ${target}
  fn read(self) -> i32 = 2`);
      expect(() => validateDeclarations(world)).toThrowError(
        expect.objectContaining({
          diagnostic: expect.objectContaining({
            code: "trait",
            span: world.catalog.impls[1]!.decl.target.span,
            message: expect.stringMatching(/Overlapping/),
          }),
        }),
      );
    },
  );

  it("keeps disjoint structural bounds on separate blanket candidates", () => {
    const world = linkedWorld(`trait Read
  fn read(self) -> i32
impl<T: { key: i32 }> Read for T
  fn read(self) -> i32 = 1
impl<T: { key: String }> Read for T
  fn read(self) -> i32 = 2`);
    validateDeclarations(world);
    const { types, catalog } = world;
    const matches = ["i32", "String", "bool"].map((id) => {
      const receiver = types.record([
        { name: "key", type: types.get(id), optional: false },
      ]);
      return catalog.impls.map((impl) => !!catalog.match(impl, receiver));
    });
    expect(matches).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
  });

  it("checks visibility again before returning a cached nominal specialization", () => {
    const world = linkedWorld(`mod hidden
  pub object Box<T: { x: i32 }> { value: T }
  pub object Point { x: i32 }
use self::hidden::{ Box, Point }`);
    validateDeclarations(world);
    const { types, program } = world;
    const box = byName(program.entry, "Box")!;
    const point = byName(program.entry, "Point")!;
    const local = box.decl.span;
    const args = [types.instantiate(point, [], local)];
    const cached = types.instantiate(box, args, local);
    expect(() => types.instantiate(box, args, program.entry.ast.span)).toThrow(
      /does not satisfy/,
    );
    expect(types.instantiate(box, args, local)).toBe(cached);
  });

  it("ties recursive nominal fields after a finite permutation", () => {
    const world = linkedWorld("object List<T, U> { next: List<U, T> }");
    validateDeclarations(world);
    const { types, program } = world;
    const list = byName(program.entry, "List")!;
    const root = types.instantiate(
      list,
      [types.get("String"), types.get("i32")],
      list.decl.span,
    );
    expect(root.fields[0]!.type.fields[0]!.type).toBe(root);
  });

  it("installs F-bounds before proving them and stops expansive constraint cycles symbolically", () => {
    const good = linkedWorld(`trait Ordered<T: Ordered<T>>
  fn compare(self, other: T) -> i32`);
    validateDeclarations(good);
    const trait = good.catalog.traits[0]!;
    expect(trait.args[0]!.bound).toBe(trait);
    const bad = linkedWorld(`trait Ordered<T: Ordered<(T, T)>>
  fn compare(self, other: T) -> i32`);
    expect(() => validateDeclarations(bad)).toThrow(
      /Unbounded recursive specialization/,
    );
    expect(() => linkedWorld("trait Cycle<T: U, U: T>")).toThrow(
      /Cyclic generic constraint/,
    );
  });
});

describe("declaration boundaries", () => {
  it("distinguishes quoted fields and rejects names impersonating type applications", () => {
    const world = linkedWorld(`type Pair = { x: i32, y: i32 }
type Single = { 'x:i32,y': i32 }`);
    validateDeclarations(world);
    const { types, program } = world;
    const resolve = (name: string) =>
      types.instantiate(
        byName(program.entry, name)!,
        [],
        program.entry.ast.span,
      );
    expect(resolve("Pair").id).not.toEqual(resolve("Single").id);
    expect(resolve("Single").fields.map((f) => f.name)).toEqual(["x:i32,y"]);
    const clash = linkedWorld(`object Box<T> { value: T }
object 'Box<i32>' { other: String }`);
    expect(() => validateDeclarations(clash)).toThrow(/identifier/);
  });

  it.each(["$place", "$missing", "$continuation", "~self"])(
    "keeps internal type %s available only to compiler-generated code",
    (name) => {
      const world = linkedWorld(`fn expose(value: '${name}') -> i32 = 0`);
      expect(world.types.get(name).id).toBe(name);
      expect(() => validateDeclarations(world)).toThrow(/Unknown type/);
    },
  );

  it("checks the linked origin of an intrinsic before checking any calls", () => {
    const source = '@intrinsic(id: "i32")\npub fn convert(n: i64) -> i32';
    const trusted = linkedWorld("use std::casts::all", {
      std: { "std::casts": source },
    });
    validateDeclarations(trusted);
    const dependency = linkedWorld("use pkg::casts::all", {
      packages: { casts: "vendor" },
      readFile: (path) => (path === "vendor/pkg.voyd" ? source : undefined),
    });
    expect(() => validateDeclarations(dependency)).toThrowError(
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          code: "access",
          span: expect.objectContaining({ file: "vendor/pkg.voyd", start: 0 }),
        }),
      }),
    );
    expect(dependency.functions).toEqual([]);
  });

  it("reserves host capability names even when the owning library is absent", () => {
    const effect = linkedWorld('@effect(id: "voyd.web.server")\ntrait Server');
    const operation = linkedWorld(`trait Clock
  @operation(id: "voyd.std.time.sleep")
  fn sleep(self) -> void`);
    for (const world of [effect, operation]) {
      expect(world.program.modules).toHaveLength(1);
      expect(() => validateDeclarations(world)).toThrow(/reserved/);
    }
  });

  it("requires concrete, finite adapter DTOs before emitting foreign calls", () => {
    const prelude = `object Entry { pub n: i32 }
object Recursive { pub next: Recursive }
@external(id: "example:adapter/entry@1")
`;
    const ok = linkedWorld(prelude + "fn write(entry: Entry) -> void");
    validateDeclarations(ok);
    expect(ok.functions).toEqual([]);
    for (const signature of [
      "fn identity<T>(entry: T) -> T",
      "fn write(pair: (Entry, Entry)) -> void",
      "fn read() -> Recursive",
      "fn send(callback: fn() -> i32) -> i32",
      "fn update(~entry: Entry) -> void",
    ]) {
      const world = linkedWorld(prelude + signature);
      expect(() => validateDeclarations(world)).toThrow(/adapter|shape/i);
    }
  });
});
