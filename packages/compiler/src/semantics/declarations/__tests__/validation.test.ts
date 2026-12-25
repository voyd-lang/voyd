import { describe, expect, it } from "vitest";
import type { Analysis, CompileOptions } from "../../../api.js";
import { Body } from "../../body.js";
import { methodSearch } from "../../method-search.js";
import { World } from "../../check.js";
import { validateDeclarations } from "../../declarations.js";
import { link } from "../../linker/index.js";
import { operationInfo } from "../../targets.js";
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
    const world = linkedWorld(`obj Pair<T, U> { a: T, b: U }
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
      const world = linkedWorld(`obj Box<T> { x: T }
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

  it("rejects a second substitution for one witness without poisoning unrelated methods", () => {
    const world = linkedWorld(`obj Slot<T> { value: T }
trait Pick
  fn pick(self) -> i32
impl<T, U> Pick for Slot<T> | Slot<U>
  fn pick(self) -> i32 = 1
type Pair = Slot<i32> | Slot<String>`);
    validateDeclarations(world);
    const { catalog, types, program } = world;
    const impl = catalog.impls[0]!;
    const pair = byName(program.entry, "Pair")!;
    const receiver = types.instantiate(pair, [], pair.decl.span);
    expect(catalog.methods(receiver, "other")).toEqual([[], []]);
    expect(() => catalog.match(impl, receiver, impl.trait)).toThrowError(
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          code: "trait",
          span: impl.decl.target.span,
          message: expect.stringMatching(/Ambiguous implementation parameters/),
        }),
      }),
    );
    expect(() => catalog.methods(receiver, "pick")).toThrow(/Ambiguous/);
  });

  it("keeps distinct trait arguments available and coalesces equal alternatives", () => {
    const world = linkedWorld(`obj Slot<T> { value: T }
trait Put<T,U>
  fn put(self, key:T, value:U) -> void
impl<A,B,C> Put<A,B> for Slot<A> | Slot<B> | Slot<C>
  fn put(self, key:A, value:B) -> void = void
type Family = Slot<i32> | Slot<String> | Slot<bool>`);
    validateDeclarations(world);
    const { catalog, types, program } = world;
    const impl = catalog.impls[0]!;
    const family = byName(program.entry, "Family")!;
    const receiver = types.instantiate(family, [], family.decl.span);
    const methods = catalog.methods(receiver, "put")[1]!;
    expect(new Set(methods.map((m) => m.trait!.id)).size).toBe(6);
    const selected = methods.find(
      (m) =>
        m.trait!.args[0]!.id === "i32" && m.trait!.args[1]!.id === "String",
    )!.trait!;
    const concrete = catalog.match(impl, receiver, selected)!;
    expect(concrete.env.get("C")!.id).toBe("bool");
    const slot = receiver.variants.find((v) => v.args[0]!.id === "i32")!;
    const coalesced = catalog.match(impl, slot)!;
    expect([...coalesced.env.values()].map((t) => t.id)).toEqual([
      "i32",
      "i32",
      "i32",
    ]);
  });

  it("filters a wide unordered family by bounds before combining alternatives", () => {
    const indices = Array.from({ length: 10 }, (_, i) => i);
    const target = indices.map((i) => `Slot<T${i}>`).join(" | ");
    const world = linkedWorld(`obj Slot<T> { value:T }
trait Select
trait Limited
trait Reject
${indices
  .map(
    (i) => `obj Item${i} {}
trait Tag${i}
impl Tag${i} for Item${i}`,
  )
  .join("\n")}
${indices
  .slice(0, 8)
  .map((i) => `impl Limited for Item${i}`)
  .join("\n")}
impl<${indices.map((i) => `T${i}: Tag${i}`).join(", ")}> Select for ${target}
impl<${indices
      .slice(0, 9)
      .map((i) => `T${i}: Limited`)
      .join(", ")}, T9> Reject for ${target}
type Family = ${indices
      .map((i) => `Slot<Item${i}>`)
      .reverse()
      .join(" | ")}`);
    validateDeclarations(world);
    const { catalog, types, program } = world;
    const family = byName(program.entry, "Family")!;
    const receiver = types.instantiate(family, [], family.decl.span);
    const match = catalog.match(catalog.impls.at(-2)!, receiver)!;
    expect([...match.env.values()].map((t) => t.name)).toEqual(
      indices.map((i) => "Item" + i),
    );
    // The last two items would both need the only unrestricted slot.
    expect(catalog.match(catalog.impls.at(-1)!, receiver)).toBeUndefined();
  });

  it("uses trait arguments and ordinary tuple members to constrain permutations", () => {
    const width = 8;
    const names = Array.from({ length: width }, (_, i) => "Item" + i);
    const parameters = names.map((_, i) => "T" + i);
    const family = (terms: string[]) =>
      terms.map((t) => "Slot<" + t + ">").join(" | ");
    const args = parameters.join(", ");
    const methods = `  fn pick(self, key: (${args})) -> i32
  fn last(self, key: ${parameters.at(-1)}) -> i32`;
    const world = linkedWorld(`obj Slot<T> { item: T }
${names.map((n) => "obj " + n + " {}").join("\n")}
trait Select<${args}>
${methods}
impl<${args}> Select<${args}> for ${family(parameters)}
${methods.replaceAll("-> i32", "-> i32 = 42")}
type Family = ${family(names.toReversed())}
fn view(f: Family, key: (${names.join(", ")})) = f.pick(key)
fn last(f: Family, key: Item0) = f.last(key)
fn infer<V, S: Select<${names.slice(0, -1).join(", ")}, V>>(s: S) = 42`);
    validateDeclarations(world);
    const { catalog, types } = world;
    const [view, last, infer] = catalog.free.values();
    const receiver = catalog.signature(view!).params[0]!.type;
    const bound = types
      .variables(infer!.decl.generics, infer!.module)
      .get("S")!.bound!;
    const witnesses = [...catalog.witnesses(receiver, bound)];
    expect(witnesses.map((w) => w.trait.args.at(-1)?.name)).toEqual([
      names.at(-1),
    ]);

    for (const candidate of [view!, last!]) {
      const sig = catalog.signature(candidate);
      const call = sig.decl.body;
      if (call?.kind !== "call" || call.callee.kind !== "member")
        throw new Error("expected a method call");
      const { name } = call.callee;
      const body = new Body(
        world,
        world.create(
          sig.decl.span,
          sig.params.map((p) => p.type.id),
        ),
        sig,
      );
      body.parameters(sig.params);
      let checks = 0;
      const possible = catalog.methods(receiver, name, {
        filter: (trait) => {
          const search = methodSearch(body, trait, {
            name,
            instance: true,
            args: call.args,
          })!;
          return {
            ...search,
            accepts(slots) {
              checks++;
              return search.accepts(slots);
            },
          };
        },
      })[1]!;
      // Counting the results alone would miss a traversal that still
      // visits 8! permutations before throwing all but a few away.
      expect(checks).toBeGreaterThan(0);
      expect(checks).toBeLessThan(4 * width * width);
      expect(possible.length).toBeLessThanOrEqual(4);
      if (name === "pick") {
        expect(
          possible.some((p) =>
            p.trait?.args.every((t, i) => t.name === names[i]),
          ),
        ).toBe(true);
      } else {
        // A single known key leaves multiple possibilities for all
        // other type arguments. Keep enough witnesses to report the tie.
        expect(
          possible.filter((p) => p.trait?.args.at(-1)?.name === names[0])
            .length,
        ).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("opens trait-only parameters for method arguments but requires evidence for a witness", () => {
    const world = linkedWorld(`obj Pass {}
trait Echo<A>
  fn echo(self, value:A) -> A
  fn fallback(self, value:A) -> A = value
impl<T> Echo<T> for Pass
  fn echo(self, value:T) -> T = value`);
    validateDeclarations(world);
    const { catalog, types } = world;
    const impl = catalog.impls[0]!;
    expect(catalog.match(impl, impl.target)).toBeUndefined();
    expect([...catalog.matches(impl, impl.target)]).toHaveLength(0);
    const selected = types.instantiate(
      impl.trait!.origin!,
      [types.get("i32")],
      impl.decl.span,
    );
    for (const name of ["echo", "fallback"]) {
      const [candidate] = catalog.methods(impl.target, name)[1]!;
      expect(candidate!.partialImpl).toBe(impl);
      expect(candidate!.receiverPattern).toBe(impl.target);
      expect(catalog.signature(candidate!).params[1]!.type).toBe(
        impl.env.get("T"),
      );
      const [fixed] = catalog.methods(impl.target, name, { selected })[1]!;
      expect(fixed!.partialImpl).toBeUndefined();
      expect(catalog.signature(fixed!).params[1]!.type.id).toBe("i32");
    }
  });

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

  it("binds renamed method parameters without confusing specialized overloads", () => {
    const world = linkedWorld(`trait Pick<Seed>
  fn pick<T>(self, seed: Seed, value: T) -> T
  fn pick(self, seed: Seed, value: i32) -> i32
obj Reader {}
impl Pick<String> for Reader
  fn pick(self, seed: String, value: i32) -> i32 = value + 1
  fn pick<U>(self, seed: String, number: U) -> U = number`);
    validateDeclarations(world);
    const { catalog, types } = world;
    const { trait, target } = catalog.impls[0]!;
    const req = catalog.requirements(trait!)[0]!;
    const signature = catalog.signature({
      ...req,
      env: new Map(req.env).set("T", types.get("i32")),
    });
    const [concrete, generic] = catalog.methods(target, "pick", {
      selected: trait,
    })[1]!;
    expect(
      catalog.resolvedImplementation(concrete!, signature),
    ).toBeUndefined();
    const selected = catalog.resolvedImplementation(generic!, signature)!;
    expect(selected.env.get("U")).toBe(types.get("i32"));
    expect(selected.receiver).toBe(target);
    const contract = catalog.resolvedRequirement(selected)!;
    expect(contract.decl).toBe(req.decl);
    expect(contract.env.get("T")).toBe(types.get("i32"));
    expect(contract.params.map((p) => p.type.id)).toEqual([
      target.id,
      "String",
      "i32",
    ]);
    expect(contract.result).toBe(selected.result);
  });

  it("uses the receiver alternatives when a generic alias retains its own layout", () => {
    const world = linkedWorld(`type Other<U> = Shape::B<U> | Shape::A<U>
union Shape<T>
  A { value: T }
  B
trait Named<T>
  fn name(self, value: T) -> T
trait Echo<T>: Named<T>
  fn echo(self, value: T) -> T
impl<U> Named<U> for Other<U>
  fn name(self, value: U) -> U = value
impl<V> Echo<V> for Shape<V>
  fn echo(self, value: V) -> V = self.name(value)`);
    validateDeclarations(world);
    const { types, program, catalog } = world;
    const shape = byName(program.entry, "Shape")!;
    const arg = types.get("i32");
    const receiver = types.instantiate(shape, [arg], shape.decl.span);
    const echo = catalog.match(catalog.impls[1]!, receiver)!;
    const [, named] = catalog.dependencies(echo.trait!);
    const inherited = catalog.match(catalog.impls[0]!, receiver, named)!;
    expect(inherited.target).toBe(receiver);
    expect(inherited.env.get("U")).toBe(arg);
    expect(inherited.trait?.id).toBe(named?.id);
    expect(catalog.methods(receiver, "name")[1]).toHaveLength(1);
  });

  it("infers an implementation parameter supplied solely by the dependency", () => {
    const world = linkedWorld(`obj Item {}
trait Produce<T>
  fn produce(self, item:T) -> T
trait Derived: Produce<String>
impl<U> Produce<U> for Item
  fn produce(self, item:U) -> U = item
impl Derived for Item`);
    validateDeclarations(world);
    const { catalog, types } = world;
    const impl = catalog.impls[1]!;
    const [, required] = catalog.dependencies(impl.trait!);
    const selected = catalog.match(catalog.impls[0]!, impl.target, required);
    expect(selected?.env.get("U")).toBe(types.get("String"));
  });

  it("retires an inapplicable nested obligation without poisoning the next candidate", () => {
    const world = linkedWorld(`trait Marker
trait Dep<T: Marker>
trait Label
  fn label(self) -> i32
impl<T: Marker & Dep<T>> Label for T
  fn label(self) -> i32 = 1
obj Book {}
impl Label for Book
  fn label(self) -> i32 = 2`);
    validateDeclarations(world);
    const { catalog } = world;
    const concrete = catalog.impls[1]!;
    const methods = catalog.methods(concrete.target, "label")[1]!;
    expect(methods.map((c) => c.decl)).toEqual(concrete.decl.methods);
    const dep = byName(world.program.entry, "Dep")!;
    expect(() =>
      world.types.instantiate(dep, [concrete.target], dep.decl.span),
    ).toThrow(/does not satisfy/);
  });

  it("checks visibility again before returning a cached nominal specialization", () => {
    const world = linkedWorld(`mod hidden
  pub obj Box<T: { x: i32 }> { priv value: T }
  pub obj Point { priv x: i32 }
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

  it("revalidates an alias resolved while indexing an implementation", () => {
    const world = linkedWorld(`trait Marker
obj Limited<T: Marker> { pub x: T }
type Invalid = Limited<i32>
impl Invalid
  fn identity(self) -> i32 = 0`);
    expect(world.catalog.impls[0]!.target.name).toBe("Limited");
    expect(() => validateDeclarations(world)).toThrow(
      /does not satisfy.*Marker/,
    );
  });

  it("ties recursive nominal fields after a finite permutation", () => {
    const world = linkedWorld("obj List<T, U> { next: List<U, T> }");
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

  it("stabilizes a growing set of alternatives after flattening the union", () => {
    const world = linkedWorld(`obj Leaf {}
obj End {}
obj List<T> { next: List<T | End> }`);
    validateDeclarations(world);
    const { types, program } = world;
    const leaf = byName(program.entry, "Leaf")!;
    const list = byName(program.entry, "List")!;
    const item = types.instantiate(leaf, [], leaf.decl.span);
    const root = types.instantiate(list, [item], list.decl.span);
    const next = root.fields[0]!.type;
    expect(next.args[0]!.variants).toHaveLength(2);
    expect(next.fields[0]!.type).toBe(next);
  });

  it("checks intersections after closing recursive fields and detecting expansion", () => {
    const world = linkedWorld(`trait Visit
obj Node { next: Node & Visit, tagged: Node & { tag: i32 } }`);
    validateDeclarations(world);
    const node = byName(world.program.entry, "Node")!;
    const type = world.types.instantiate(node, [], node.decl.span);
    expect(type.fields[0]!.type.fields[0]!.type).toBe(type.fields[0]!.type);
    expect(
      type.fields[1]!.type.fields.some((field) => field.name === "tag"),
    ).toBe(true);
    const growing = linkedWorld(`trait Visit
obj Node<T> { next: Node<(T, T)> & Visit }`);
    expect(() => validateDeclarations(growing)).toThrow(
      /Unbounded recursive specialization/,
    );
    const conflict = linkedWorld(`obj Node { tag:i32 }
type Bad = Node & { tag: String }`);
    expect(() => validateDeclarations(conflict)).toThrow(
      /Conflicting intersection field/,
    );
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
  it("diagnoses a reserved path root before looking up a trait by name", () => {
    expect(() => linkedWorld("trait self")).toThrow(/reserved.*module path/);
  });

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
    const clash = linkedWorld(`obj Box<T> { value: T }
obj 'Box<i32>' { other: String }`);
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
    const derived = linkedWorld(
      '@capability(id: "voyd")\ntrait User\n  fn std(self) -> void',
    );
    const relative = linkedWorld(
      '@capability(id: "voyd")\ntrait User\n  @operation(id: ".web.server")\n  fn start(self) -> void',
    );
    for (const world of [effect, operation, derived, relative]) {
      expect(world.program.modules).toHaveLength(1);
      expect(() => validateDeclarations(world)).toThrow(/reserved/);
    }
  });

  it("validates derived capability identities with explicit ones and supports the legacy spelling", () => {
    const invalid = [
      [
        '@capability(id: "demo.db")\nfn read() -> i32 = 1',
        /belongs on a trait/,
      ],
      [
        '@capability(id: "demo.db")\n@effect(id: "old")\ntrait Db',
        /Duplicate attribute/,
      ],
      [
        '@capability(id: "demo.db")\ntrait Db\n  @operation(id: ".")\n  fn get(self) -> void',
        /relative operation/,
      ],
      [
        '@capability(id: "demo.db")\ntrait Db\n  fn get(self) -> void\n  @operation(id: ".get")\n  fn other(self) -> void',
        /Duplicate operation identity demo.db.get/,
      ],
      [
        '@capability(id: "demo.db")\ntrait Db\n  fn get(self) -> void\ntrait Other\n  @operation(id: "demo.db.get")\n  fn read(self) -> void',
        /Duplicate operation identity demo.db.get/,
      ],
    ] as const;
    for (const [source, expected] of invalid)
      expect(() => validateDeclarations(linkedWorld(source))).toThrow(expected);
  });

  it("derives matching operation IDs from declarations and selected calls", () => {
    const world = linkedWorld(`@effect(id: "example.reader")
trait Reader<T>
  fn read(self, { offset: i32 }) -> T
  fn read(self, { limit: i32 }) -> T
  @operation(id: "example.reader.convert")
  fn convert<U>(self, value: U) -> T
trait Plain<T>
  fn read(self) -> T
@capability(id: "example.store")
trait Store<T>
  @operation(id: ".by_key")
  fn lookup(self, key: String) -> T
  @operation(id: "legacy.by_id")
  fn lookup(self, id: i64) -> T
  fn read(self) -> T`);
    validateDeclarations(world);
    const { types, program, catalog } = world;
    const ids = (name: string, type: string) => {
      const owner = byName(program.entry, name)!;
      const trait = types.instantiate(
        owner,
        [types.get(type)],
        owner.decl.span,
      );
      return catalog.requirements(trait).map((req) => {
        const env = new Map(req.env);
        for (const parameter of req.decl.generics)
          env.set(parameter.name, types.get("bool"));
        const handler = catalog.signature({ ...req, env });
        const call = {
          ...handler,
          operation: true,
          params: handler.params.slice(1),
        };
        expect(operationInfo(world, call)).toEqual(
          operationInfo(world, handler),
        );
        return operationInfo(world, handler).id;
      });
    };
    expect(ids("Reader", "i32")).toEqual([
      "example.reader<i32>::read(offset:i32)",
      "example.reader<i32>::read(limit:i32)",
      "example.reader.convert<i32,bool>",
    ]);
    expect(ids("Reader", "String")[2]).toBe(
      "example.reader.convert<String,bool>",
    );
    expect(ids("Plain", "i32")).toEqual(["src::main::Plain<i32>::read()"]);
    expect(ids("Store", "String")).toEqual([
      "example.store.by_key<String>",
      "legacy.by_id<String>",
      "example.store.read<String>",
    ]);
  });

  it("requires concrete, finite adapter DTOs before emitting foreign calls", () => {
    const prelude = `obj Entry { pub n: i32 }
obj Recursive { pub next: Recursive }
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
