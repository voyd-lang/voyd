import { fail, type Span } from "../source.js";
import type { Implementation } from "./catalog.js";
import type { World } from "./check.js";
import { display, hasParam, same, type Ty } from "./types.js";

/** Check a concrete request at the caller, including all nested alternatives. */
export function checkData(
  world: World,
  type: Ty,
  op: string,
  span: Span,
): void {
  if (!requests.has(op) || op === "try_shape_of" || hasParam(type)) return;
  if (
    type.id === "void" &&
    (op === "decode" || op === "decode_data" || op === "decode_json_data")
  ) {
    fail(span, "Decoding requires a value-bearing type, found void");
  }

  const complete = new Set<string>();
  const active = new Map<string, number>();
  function visit(t: Ty, recordDepth: number) {
    if (complete.has(t.id) || scalars.has(t.id)) return;
    const parentDepth = active.get(t.id);
    if (parentDepth !== undefined) {
      // Recursion through an object is a graph edge. A direct cycle of
      // custom representations would keep converting without consuming data.
      if (recordDepth === parentDepth) {
        fail(span, "Recursive CustomDto representation for " + display(t));
      }
      return;
    }
    if (active.size >= 128) {
      fail(span, "Data shape exceeds 128 nested types near " + t.name);
    }
    active.set(t.id, recordDepth);
    const custom = customFor(world, t);
    if (custom) {
      visit(custom.representation, recordDepth);
    } else if (t.kind === "tuple" || t.origin?.id === "Array") {
      t.args.forEach((arg) => visit(arg, recordDepth));
    } else if (t.kind === "union") {
      t.variants.forEach((variant) => visit(variant, recordDepth));
    } else if (t.kind === "object" || t.kind === "record") {
      for (const field of t.fields) {
        if (field.decl && !field.decl.pub) {
          fail(
            span,
            `Data shape cannot include private field ${display(t)}.${field.name}`,
          );
        }
        visit(field.type, recordDepth + 1);
      }
    } else {
      fail(span, "Unsupported data shape for " + display(t));
    }
    active.delete(t.id);
    complete.add(t.id);
  }
  visit(type, 0);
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
  "shape_of",
  "try_shape_of",
  "encode",
  "decode",
  "encode_data",
  "decode_data",
  "encode_json_data",
  "decode_json_data",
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
        "Conflicting CustomDto representations for " + display(type),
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
