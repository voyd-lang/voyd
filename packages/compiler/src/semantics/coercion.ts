import { fail, type Span } from "../source.js";
import { Body } from "./body.js";
import { retainRows } from "./callbacks.js";
import type { IR } from "./codegen-view/index.js";
import { closure } from "./functions.js";
import {
  block,
  get,
  read,
  runtime,
  select,
  snapshot,
  type Value,
} from "./ir.js";
import {
  memberType,
  options,
  parameterType,
  same,
  type Member,
  type Ty,
} from "./types.js";
import { forwardsWitness, hasWitness, writableProjection } from "./witness.js";

/** Width subtyping normally changes only the static view. A conversion
 * that introduces a trait object also needs a witness at the exact point
 * where a concrete value crosses the interface, including nested fields. */
export function coerce(b: Body, value: Value, target: Ty, span: Span): Value {
  const source = value.type;
  b.relations.check(source, target, b.scope.module, span);
  const type = retainRows(b.types, target, [source]);
  const closed = target.fn?.row && !target.fn.row.open;
  if (!needsWitness(b, source, type))
    return closed
      ? { ...value, type, callable: undefined }
      : { ...value, type };
  if (hasWitness(type)) {
    b.world.receivers.add(source);
    const ir = runtime(span, "trait", type.id, [snapshot(value)], {
      types: [source.id],
      targets: fieldAdapters(b, value, type),
    });
    return { type, ir, fresh: true };
  }
  if (hasWitness(source) && type.kind !== "record" && type.kind !== "tuple") {
    const ir = runtime(span, "trait_payload", type.id, [value.ir]);
    return { type, ir };
  }
  if (source.fn) {
    const result = convertResult(b, value, { type, span });
    return closed ? { ...result, callable: undefined } : result;
  }
  const items: IR[] = [];
  const stable = b.store(value.ir, items);
  items.push(
    byAlternative({ type: source, ir: stable }, type, (from) =>
      convertFields(b, from, type),
    ),
  );
  return { type, ir: block(items, span), fresh: true };
}

function needsWitness(b: Body, source: Ty, target: Ty): boolean {
  if (same(source, target) || source.id === "never") return false;
  if (hasWitness(target))
    return (
      !forwardsWitness(b.catalog, source, target) ||
      target.fields.some((field) => needsFieldWitness(b, source, field))
    );
  if (hasWitness(source)) return true;
  if (target.fn && source.fn)
    return needsWitness(b, source.fn.result, target.fn.result);
  if (target.kind !== "record" && target.kind !== "tuple") return false;
  return target.fields.some((field) => needsFieldWitness(b, source, field));
}

function needsFieldWitness(b: Body, source: Ty, field: Member): boolean {
  const origin = fieldOrigin(source, field.name);
  if (origin.kind === "union")
    return origin.variants.some((variant) =>
      needsFieldWitness(b, variant, field),
    );
  const found = origin.fields.find((f) => f.name === field.name);
  return !!found && needsWitness(b, found.type, field.type);
}

/** A union has no single field layout. Its variants may all satisfy a
 * structural view, each with a different conversion for the same field. */
function fieldOrigin(source: Ty, name: string): Ty {
  if (
    source.kind !== "intersection" ||
    source.fields.some((f) => f.name === name)
  )
    return source;
  for (const part of source.args) {
    const origin = fieldOrigin(part, name);
    if (
      origin.kind === "union" &&
      origin.variants.every((v) => v.fields.some((f) => f.name === name))
    )
      return origin;
  }
  return source;
}

/** A mutable method can replace the hidden receiver or any of its fields.
 * Generate a pure adapter only for fields whose representation changes,
 * and project the current value each time the field is read. */
function fieldAdapters(
  b: Body,
  source: Value,
  target: Ty,
): Record<string, string> | undefined {
  const fields = target.fields.filter((field) =>
    needsFieldWitness(b, source.type, field),
  );
  if (!fields.length) return;
  const { span } = source.ir;
  const targets: Record<string, string> = Object.create(null);
  for (const field of fields) {
    const type = memberType(field, b.types);
    const fn = b.world.create(span, [source.type.id], type);
    const child = new Body(b.world, fn, b.scope);
    const input = { type: source.type, ir: get(span, 0, source.type.id) };
    const ir = convertField(child, input, field);
    child.finish({ type, ir });
    targets["read:" + field.name] = fn.view.id;
    const update = writeAdapter(b, source, {
      field,
      writable: writableProjection(target, field),
    });
    if (update) targets["write:" + field.name] = update;
  }
  return targets;
}

/** A field exposed as X may itself be stored as X & Read. Restore the
 * concrete field representation before writing through the receiver loan. */
function writeAdapter(
  b: Body,
  source: Value,
  { field, writable }: { field: Member; writable: boolean },
): string | undefined {
  const { name } = field;
  const { span } = source.ir;
  const origin = fieldOrigin(source.type, name);
  const stored = (owner: Ty) =>
    owner.fields.find((member) => member.name === name)!;
  // A present payload retains the witness chosen when it was initialized.
  // An absent optional needs a valid conversion from every replacement.
  const preserve = writable && !field.optional;
  if (
    !preserve &&
    !options(origin).every((part) =>
      b.relations.fits(field.type, stored(part).type, b.scope.module),
    )
  ) {
    if (writable)
      fail(
        span,
        "Cannot restore missing trait witness for optional field " + name,
        "access",
      );
    return;
  }
  const type = b.types.get("void");
  const input = memberType(field, b.types);
  const fn = b.world.create(span, ["$place", input.id], type);
  const child = new Body(b.world, fn, b.scope);
  const place = get(span, 0, "$place");
  const value = get(span, 1, input.id);
  const receiver = fieldReceiver(
    { type: source.type, ir: read(place, source.type) },
    name,
  );
  const lens = runtime(span, "lens", "$place", [place], { name });
  const ir = byAlternative(receiver, type, (from) => {
    const target = stored(from.type);
    const storage = memberType(target, b.types);
    const converted = preserve
      ? runtime(span, "trait_rebind", storage.id, [read(lens, storage), value])
      : convertMember(child, value, { actual: field, target });
    return runtime(span, "write", "void", [lens, converted]);
  });
  child.finish({ type, ir });
  return fn.view.id;
}

function byAlternative(
  value: Value,
  type: Ty,
  convert: (source: Value) => IR,
): IR {
  if (value.type.kind !== "union") return convert(value);
  const { ir } = value;
  return value.type.variants.reduceRight<IR>((otherwise, variant, i, all) => {
    const yes = convert({ type: variant, ir });
    if (i === all.length - 1) return yes;
    const is = runtime(ir.span, "is", "bool", [ir], { name: variant.id });
    return select(ir.span, type.id, is, yes, otherwise);
  }, ir);
}

function convertFields(b: Body, source: Value, type: Ty): IR {
  const { span } = source.ir;
  const args = type.fields.map((f) => convertField(b, source, f));
  if (type.kind === "tuple") return runtime(span, "tuple", type.id, args);
  return runtime(span, "record", type.id, args, {
    names: type.fields.map((f) => f.name),
  });
}

function fieldReceiver(source: Value, name: string): Value {
  const type = fieldOrigin(source.type, name);
  if (type === source.type) return source;
  const ir = hasWitness(source.type)
    ? runtime(source.ir.span, "trait_payload", type.id, [source.ir])
    : source.ir;
  return { type, ir };
}

function convertField(b: Body, source: Value, target: Member): IR {
  const { name } = target;
  const receiver = fieldReceiver(source, name);
  return byAlternative(receiver, memberType(target, b.types), (from) => {
    const actual = from.type.fields.find((f) => f.name === name)!;
    const type = memberType(actual, b.types);
    const ir = runtime(source.ir.span, "field", type.id, [from.ir], { name });
    return convertMember(b, ir, { actual, target });
  });
}

function convertMember(
  b: Body,
  ir: IR,
  { actual, target: f }: { actual: Member; target: Member },
): IR {
  const { span } = ir;
  if (!needsWitness(b, actual.type, f.type))
    return snapshot({ type: memberType(actual, b.types), ir });
  if (!f.optional) return coerce(b, { type: actual.type, ir }, f.type, span).ir;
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
  setup.push(select(span, b.types.optional(f.type).id, absent, field, present));
  return block(setup, span);
}

/** A covariant result may need a witness too. Capture the original closure
 * once and perform the result conversion inside a typed Wasm adapter. */
function convertResult(
  b: Body,
  value: Value,
  { type, span }: { type: Ty; span: Span },
): Value {
  const target = type.fn!;
  const source = value.type.fn!;
  const inputs = target.params.map((p) =>
    p.decl.mutable ? "$place" : parameterType(p, b.types).id,
  );
  const fn = b.world.create(span, [value.type.id, ...inputs], target.result);
  const child = new Body(b.world, fn, b.scope);
  const args = fn.view.params.map((id, i) => get(span, i, id));
  const ir = runtime(span, "invoke", source.result.id, args);
  const closed = target.row && !target.row.open;
  const implementation = closed ? undefined : value.callable?.implementation;
  if (implementation) child.forward(implementation, span);
  child.require(
    (closed ? target.row : source.row)?.types.filter(
      (t) => !implementation?.needs.has(t.id),
    ) ?? [],
    span,
  );
  child.finish({ type: source.result, ir });
  return closure(fn, type, [value.ir], span);
}
