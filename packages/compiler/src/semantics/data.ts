import { typeText } from "./type-text.js";
import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import { fail, type Span } from "../source.js";
import type { Implementation } from "./catalog.js";
import type { World } from "./check.js";
import { hasParam, same, type Ty } from "./types.js";

/** Check a concrete request at the caller, including all nested alternatives. */
export function checkData(
  world: World,
  type: Ty,
  op: string,
  span: Span,
): string | undefined {
  if (!requests.has(op) && !routes.has(op)) return;
  if (hasParam(type)) return;
  if (op === "try_shape_of" || routes.has(op)) return shapeId(world, type);
  if (
    type.id === "void" &&
    (op === "decode" || op === "decode_data" || op === "decode_json_data")
  ) {
    fail(span, "Decoding requires a value-bearing type, found void");
  }

  const issue = dataIssue(world, type, op === "external");
  if (issue) fail(span, issue);
  return op === "shape_of" ? shapeId(world, type) : undefined;
}

/** A capability may also contain methods usable only by platform providers. */
export function supportsAdapterData(world: World, type: Ty): boolean {
  return !hasParam(type) && !dataIssue(world, type, true);
}

function dataIssue(
  world: World,
  type: Ty,
  external: boolean,
): string | undefined {
  const complete = new Set<string>();
  const active = new Map<string, number>();
  function visit(t: Ty, wireDepth: number): string | undefined {
    if (complete.has(t.id) || scalars.has(t.id)) return;
    const parentDepth = active.get(t.id);
    if (parentDepth !== undefined) {
      if (external)
        return "External adapter requires a nonrecursive DTO schema";
      // Recursion through a wire container is a graph edge. A direct cycle of
      // custom representations would keep converting without consuming data.
      if (wireDepth === parentDepth)
        return "Recursive CustomDto representation for " + typeText(t);
      return;
    }
    if (active.size >= 128)
      return "Data shape exceeds 128 nested types near " + t.name;
    active.set(t.id, wireDepth);
    const issue = members(t, wireDepth);
    active.delete(t.id);
    complete.add(t.id);
    return issue;
  }
  function members(t: Ty, wireDepth: number): string | undefined {
    const custom = customFor(world, t);
    if (custom) return visit(custom.representation, wireDepth);
    if (t.kind === "tuple" || t.origin?.id === "Array" || t.kind === "union") {
      if (external && t.kind === "tuple")
        return "External adapter requires a named record instead of a tuple";
      for (const child of t.kind === "union" ? t.variants : t.args) {
        const issue = visit(child, wireDepth + 1);
        if (issue) return issue;
      }
      return;
    }
    if (t.kind !== "object" && t.kind !== "record")
      return "Unsupported data shape for " + typeText(t);
    for (const field of t.fields) {
      if (field.decl && !field.decl.pub)
        return `Data shape cannot include private field ${typeText(t)}.${field.name}`;
      const issue = visit(field.type, wireDepth + 1);
      if (issue) return issue;
    }
  }
  return visit(type, 0);
}

/** Shape keys describe a spelling of a type. Equivalent record and union
 * declarations share the runtime id while retaining distinct docs and order. */
export function shapeId(world: World, type: Ty): string {
  if (scalars.has(type.id)) return type.id;
  const requests = world.types.shapeRequests;
  const previous = requests.get(type);
  if (previous) return previous;
  const key = "#shape" + requests.size;
  requests.set(type, key);
  return key;
}

/** Walk the requested graphs once, after custom conversion targets are known.
 * Register each node before traversing its children to close recursive edges. */
export function linkShapes(
  world: World,
  types: Record<string, TypeInfo>,
): void {
  const child = (type: Ty) => shapeId(world, type);
  for (const [type, key] of world.types.shapeRequests) {
    const canonical = types[type.id];
    if (!canonical) continue;
    const alias = type.layout?.alias?.ref.decl;
    const info: TypeInfo = {
      ...canonical,
      canonical: type.id,
      name: alias?.name ?? type.name,
      doc: alias?.doc ?? type.origin?.decl.doc,
    };
    types[key] = info;
    if (canonical.custom) {
      const custom = customFor(world, type);
      if (custom) {
        info.custom = {
          ...canonical.custom,
          representation: child(custom.representation),
        };
      }
    } else if (type.kind === "union") {
      info.variants = type.variants.map(child);
    } else if (type.kind === "tuple" || type.origin?.id === "Array") {
      info.args = type.args.map(child);
    } else if (type.kind === "record" || type.kind === "object") {
      info.fields = type.fields.map((f) => ({
        name: f.name,
        type: child(f.type),
        optional: f.optional,
        doc: f.decl?.doc,
        private: !!f.decl && !f.decl.pub,
      }));
    }
  }
}

/**
 * Host entries can use a custom type without calling a codec explicitly.
 * Compile both conversions using the same concrete substitution as the
 * implementation. Keep the graph in artifact metadata free of ASTs.
 */
export function linkData(world: World): void {
  if (!world.catalog.impls.some(isCustom)) return;
  for (const type of world.types.table.values()) {
    if (type.kind !== "object" || hasParam(type)) continue;
    // Opening lazy fields may register further specializations, including
    // a custom payload exposed only inside a public record.
    void type.fields;
    const custom = customFor(world, type);
    if (!custom) continue;
    const { implementation, representation } = custom;
    const read = conversion(world, implementation, "read");
    const write = conversion(world, implementation, "write");
    world.metadata.set(type.id, {
      ...world.metadata.get(type.id),
      custom: { representation: representation.id, read, write },
    });
  }
}

const requests = new Set([
  "external",
  "shape_of",
  "try_shape_of",
  "encode",
  "decode",
  "encode_data",
  "decode_data",
  "encode_json_data",
  "decode_json_data",
]);
const routes = new Set([
  "web_get",
  "web_post",
  "web_put",
  "web_patch",
  "web_delete",
]);
const scalars = new Set([
  "bool",
  "i32",
  "i64",
  "f32",
  "f64",
  "String",
  "Bytes",
  "void",
]);

const isCustom = (impl: Implementation) =>
  impl.trait?.origin?.id === "CustomDto" && impl.trait.origin.module.trusted;

type Custom = { implementation: Implementation; representation: Ty };

function customFor(world: World, type: Ty): Custom | undefined {
  if (type.kind !== "object") return;
  let selected: Custom | undefined;
  for (const impl of world.catalog.impls) {
    if (!isCustom(impl)) continue;
    const implementation = world.catalog.match(impl, type);
    if (!implementation?.trait) continue;
    const [target, representation] = implementation.trait.args;
    if (!same(target, type)) {
      fail(
        impl.decl.span,
        "CustomDto must describe its own target type",
        "trait",
      );
    }
    if (selected) {
      fail(
        impl.decl.span,
        "Conflicting CustomDto representations for " + typeText(type),
        "trait",
      );
    }
    selected = { implementation, representation };
  }
  return selected;
}

function conversion(
  world: World,
  implementation: Implementation,
  name: "read" | "write",
): string {
  const { module, env, target, trait } = implementation;
  const method = implementation.decl.methods.find((decl) => decl.name === name);
  if (!method)
    fail(implementation.decl.span, "CustomDto requires " + name, "trait");
  const signature = world.catalog.signature({
    decl: method,
    module,
    env,
    receiver: target,
    trait,
  });
  const fn = world.function(signature);
  if (fn.needs.size) {
    fail(
      method.span,
      "CustomDto conversions must have an empty effect row",
      "effect",
    );
  }
  return fn.view.id;
}
