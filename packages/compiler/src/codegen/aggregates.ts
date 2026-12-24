import binaryen from "binaryen";
import type {
  Artifact,
  FunctionView,
  IR,
  TypeId,
} from "../semantics/codegen-view/index.js";
import { mapChildren } from "./ir-children.js";
import { resultType, valueType } from "./runtime.js";
import { aggregateSources, type AggregateSource } from "./aggregate-sources.js";

type Field = { name: string; type: TypeId };
export type Aggregate = {
  id: TypeId;
  nominal: boolean;
  fields: readonly Field[];
  wasm: binaryen.Type;
};

export type AggregateSignature = {
  params: binaryen.Type[];
  result: binaryen.Type;
  slots: { index: number; aggregate?: Aggregate }[];
};

export type AggregatePlan = {
  signatures: ReadonlyMap<string, AggregateSignature>;
  value: (node: IR) => Aggregate | undefined;
  source: (node: IR) => AggregateSource | undefined;
  immutable: (type: TypeId) => boolean;
};

type Input = {
  functions: readonly FunctionView[];
  types: Artifact["types"];
  resumable: ReadonlySet<string | number>;
  indirect: ReadonlySet<string>;
  instrument: boolean;
};

/** Keep each flow of record values in one representation. A location, call
 * result and all its uses must agree, including both arms of a branch and the
 * back edge of a recursive call. Escaping any of them keeps that whole flow
 * on the ordinary object ABI. Other values of the same type are independent. */
export function planAggregates(input: Input): AggregatePlan {
  const { functions, types, resumable, instrument } = input;
  const shapes = scalarShapes(types);
  const opaque = fixedSignatures(input);
  const bindings = new Map<string, Bindings>();
  const sources = aggregateSources({ functions, shapes, opaque, instrument });
  const region = (type: TypeId) => {
    const shape = shapes.get(type);
    return shape && new Region(shape);
  };
  for (const fn of functions) {
    if (resumable.has(fn.id)) continue;
    const fixed = opaque.has(fn.id);
    const params = fn.params.map((type) => (fixed ? undefined : region(type)));
    // Keep the expanded signature under the Wasm engine's parameter limit.
    if (params.reduce((n, p) => n + (p?.shape.fields.length ?? 1), 0) > 1000)
      params.fill(undefined);
    bindings.set(fn.id, {
      slots: [...params, ...fn.locals.map(region)],
      result: fixed || sources.forwarded(fn.id) ? undefined : region(fn.result),
    });
  }
  const values = new WeakMap<IR, Region>();
  const context = { bindings, values, source: sources.source, region };
  for (const fn of functions) {
    const own = bindings.get(fn.id);
    if (own) inspect(fn, own, context);
  }
  const signatures = new Map<string, AggregateSignature>();
  for (const fn of functions) {
    const own = bindings.get(fn.id);
    if (own) signatures.set(fn.id, signature(fn, own));
  }
  return {
    signatures,
    source: sources.source,
    value: (node) => values.get(node)?.scalar(),
    immutable: (type) => !!shapes.get(type)?.nominal,
  };
}

type Bindings = { slots: (Region | undefined)[]; result?: Region };
type Context = {
  bindings: ReadonlyMap<string, Bindings>;
  values: WeakMap<IR, Region>;
  source: AggregatePlan["source"];
  region: (type: TypeId) => Region | undefined;
};

function inspect(fn: FunctionView, own: Bindings, context: Context) {
  const { bindings, values, source } = context;
  const discard = (node: IR) => visit(node, undefined);
  function visit(node: IR, sink: Region | "projection" | undefined): IR {
    const part = values.get(node) ?? context.region(node.type);
    if (part) values.set(node, part);
    if (sink !== "projection" && node.type !== "never") join(part, sink);
    switch (node.kind) {
      case "get":
        join(part, own.slots[node.slot]);
        return node;
      case "set": {
        const slot = own.slots[node.slot];
        if (node.type !== "void" || node.slot < fn.params.length) {
          slot?.escape();
          part?.escape();
        }
        visit(node.value, slot);
        return node;
      }
      case "block":
        node.items.forEach((item, i) =>
          visit(item, i === node.items.length - 1 ? part : undefined),
        );
        return node;
      case "if":
        discard(node.condition);
        visit(node.yes, part);
        visit(node.no, part);
        return node;
      case "return":
        visit(node.value, own.result);
        return node;
      case "call": {
        const target = bindings.get(node.target);
        node.args.forEach((arg, i) => {
          const parameter = target?.slots[i];
          if (arg.type === "never") parameter?.escape();
          visit(arg, parameter);
        });
        if (part && source(node)) part.construct();
        else join(part, target?.result);
        return node;
      }
      case "runtime": {
        const [arg] = node.args;
        if (node.op === "field" && arg && node.args.length === 1) {
          visit(arg, "projection");
          const from = values.get(arg);
          const field = from?.shape.fields.find(
            (f) => f.name === node.data?.name,
          );
          if (field?.type !== node.type) from?.escape();
          part?.escape();
          return node;
        }
        if (part && node.op === "copy" && arg && node.args.length === 1) {
          visit(arg, part);
          return node;
        }
        if (part && source(node)) {
          part.construct();
          return mapChildren(node, discard);
        }
        // A module constant still initializes lazily and retains its boxed
        // value. Read it once before projecting any fields for a scalar use.
        if (part?.shape.nominal && node.op === "constant" && !node.args.length)
          return node;
        break;
      }
    }
    part?.escape();
    return mapChildren(node, discard);
  }
  visit(fn.body, own.result);
}

function scalarShapes(types: Artifact["types"]) {
  const shapes = new Map<TypeId, Aggregate>();
  for (const [id, info] of Object.entries(types)) {
    if (info.kind !== "object" && info.kind !== "record") continue;
    const { fields } = info;
    // Limit arity growth and the number of simultaneously live operands.
    if (!fields?.length || fields.length > 8) continue;
    if (fields.some((f) => f.optional || valueType(f.type) === binaryen.eqref))
      continue;
    shapes.set(id, {
      id,
      nominal: info.kind === "object",
      fields,
      wasm: binaryen.createType(fields.map((field) => valueType(field.type))),
    });
  }
  return shapes;
}

function fixedSignatures({ functions, resumable, indirect }: Input) {
  const fixed = new Set(indirect);
  function observe(node: IR): IR {
    if (node.kind === "call") fixed.add(node.target);
    return mapChildren(node, observe);
  }
  for (const fn of functions) {
    if (fn.exportNames.length || fn.exportedExternal) fixed.add(fn.id);
    // Segmented functions save source slots across waits. None of their
    // direct edges may require a different convention during restoration.
    if (resumable.has(fn.id)) observe(fn.body);
  }
  return fixed;
}

function signature(fn: FunctionView, own: Bindings): AggregateSignature {
  const params: binaryen.Type[] = [];
  const slots = own.slots.map((part, i) => {
    const aggregate = part?.scalar();
    if (i >= fn.params.length)
      return { index: params.length + i - fn.params.length, aggregate };
    const index = params.length;
    if (aggregate) {
      for (const field of aggregate.fields) params.push(valueType(field.type));
    } else params.push(valueType(fn.params[i]!));
    return { index, aggregate };
  });
  const result = own.result?.scalar()?.wasm ?? resultType(fn.result);
  return { params, result, slots };
}

// Union by size bounds the walk even in long chains of mutually recursive
// functions. A region without any actual constructor has no allocation to save.
class Region {
  private parent?: Region;
  private size = 1;
  private boxed = false;
  private fresh = false;

  constructor(readonly shape: Aggregate) {}

  private root(): Region {
    let region: Region = this;
    while (region.parent) region = region.parent;
    return region;
  }

  construct() {
    this.root().fresh = true;
  }

  escape() {
    this.root().boxed = true;
  }

  scalar() {
    const root = this.root();
    return root.fresh && !root.boxed ? this.shape : undefined;
  }

  link(other: Region) {
    const a = this.root();
    const b = other.root();
    if (a === b) return;
    const [parent, child] = a.size >= b.size ? [a, b] : [b, a];
    child.parent = parent;
    parent.size += child.size;
    parent.boxed ||= child.boxed;
    parent.fresh ||= child.fresh;
  }
}

function join(a?: Region, b?: Region) {
  if (a && b && a.shape === b.shape) return a.link(b);
  a?.escape();
  b?.escape();
}
