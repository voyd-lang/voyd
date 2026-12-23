import { describe, expect, it } from "vitest";
import type { Analysis } from "../../../api.js";
import { World } from "../../check.js";
import { validateDeclarations } from "../../declarations.js";
import { link } from "../../linker/index.js";
import { byName } from "../../types.js";

// Stop before checking bodies. This exercises the symbolic catalog, the
// obligations it leaves on Types, and its original declaration spans.
function linkedWorld(source: string) {
  const analysis: Analysis = {
    modules: {},
    definitions: [],
    references: [],
    diagnostics: [],
  };
  const options = { entryPath: "src/main.voyd", source };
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
