import type { Span } from "../source.js";
import { Body } from "./body.js";
import { retainRows } from "./callbacks.js";
import type { IR } from "./codegen-view/index.js";
import { closure } from "./functions.js";
import { block, get, runtime, select, snapshot, type Value } from "./ir.js";
import { parameterType, same, type Ty } from "./types.js";

/** Width subtyping normally changes only the static view. A conversion
 * that introduces a trait object also needs a witness at the exact point
 * where a concrete value crosses the interface, including nested fields. */
export function coerce(b: Body, value: Value, target: Ty, span: Span): Value {
  const source = value.type;
  b.relations.check(source, target, b.scope.module, span);
  const type = retainRows(b.types, target, [source]);
  if (!needsWitness(source, type)) return { ...value, type };
  if (type.kind === "trait") {
    b.world.receivers.add(source);
    const ir = runtime(span, "trait", type.id, [snapshot(value)], {
      types: [source.id],
    });
    return { type, ir, fresh: true };
  }
  if (source.fn) return convertResult(b, value, type, span);
  const items: IR[] = [];
  const stable = b.store(value.ir, items);
  const convert = (from: Ty) =>
    from.kind === "union"
      ? convertVariant(b, { type: from, ir: stable }, type)
      : convertFields(b, { type: from, ir: stable }, type);
  items.push(convert(source));
  return { type, ir: block(items, span), fresh: true };
}

function needsWitness(source: Ty, target: Ty): boolean {
  if (same(source, target) || source.id === "never") return false;
  if (target.kind === "trait") return source.kind !== "trait";
  if (target.fn && source.fn)
    return needsWitness(source.fn.result, target.fn.result);
  if (target.kind !== "record" && target.kind !== "tuple") return false;
  if (source.kind === "union")
    return source.variants.some((t) => needsWitness(t, target));
  return target.fields.some((field) => {
    const found = source.fields.find((f) => f.name === field.name);
    return !!found && needsWitness(found.type, field.type);
  });
}

function convertVariant(b: Body, value: Value, type: Ty): IR {
  const { ir } = value;
  return value.type.variants.reduceRight<IR>((otherwise, variant, i, all) => {
    const yes = convertFields(b, { type: variant, ir }, type);
    if (i === all.length - 1) return yes;
    const is = runtime(ir.span, "is", "bool", [ir], { name: variant.id });
    return select(ir.span, type.id, is, yes, otherwise);
  }, ir);
}

function convertFields(b: Body, source: Value, type: Ty): IR {
  const { span } = source.ir;
  const args = type.fields.map((f) => {
    const actual = source.type.fields.find((m) => m.name === f.name)!;
    const fieldType = actual.optional
      ? b.types.optional(actual.type)
      : actual.type;
    const ir = runtime(span, "field", fieldType.id, [source.ir], {
      name: f.name,
    });
    if (!needsWitness(actual.type, f.type))
      return snapshot({ type: fieldType, ir });
    if (!f.optional)
      return coerce(b, { type: actual.type, ir }, f.type, span).ir;
    const setup: IR[] = [];
    const field = b.store(ir, setup);
    const payload = runtime(span, "field", actual.type.id, [field], {
      name: "value",
    });
    const boxed = coerce(b, { type: actual.type, ir: payload }, f.type, span);
    const some = b.types.standard("Some", [f.type]);
    const present = runtime(span, "record", some.id, [boxed.ir], {
      names: ["value"],
    });
    const absent = runtime(span, "is", "bool", [field], { name: "None" });
    setup.push(
      select(span, b.types.optional(f.type).id, absent, field, present),
    );
    return block(setup, span);
  });
  if (type.kind === "tuple") return runtime(span, "tuple", type.id, args);
  return runtime(span, "record", type.id, args, {
    names: type.fields.map((f) => f.name),
  });
}

/** A covariant result may need a witness too. Capture the original closure
 * once and perform the result conversion inside a typed Wasm adapter. */
function convertResult(b: Body, value: Value, type: Ty, span: Span): Value {
  const target = type.fn!;
  const source = value.type.fn!;
  const inputs = target.params.map((p) =>
    p.decl.mutable ? "$place" : parameterType(p, b.types).id,
  );
  const fn = b.world.create(span, [value.type.id, ...inputs], target.result);
  const child = new Body(b.world, fn, b.scope);
  const args = fn.view.params.map((id, i) => get(span, i, id));
  const ir = runtime(span, "invoke", source.result.id, args);
  const implementation = b.world.callbacks.get(value.type);
  if (implementation) child.forward(implementation, span);
  child.require(
    source.row?.types.filter((t) => !implementation?.needs.has(t.id)) ?? [],
    span,
  );
  child.finish({ type: source.result, ir });
  return closure(fn, type, [value.ir], span);
}
