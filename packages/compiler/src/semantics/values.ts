import { typeText } from "./type-text.js";
import { numericHint } from "./numbers.js";
import type { Expr, Expression } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { block, runtime, select, snapshot, type Value } from "./ir.js";
import { fieldVisible, memberType, options, same, type Ty } from "./types.js";
import type { IR } from "./codegen-view/index.js";
import { segment } from "./access.js";
import { lexicalExit } from "./exits.js";
import { checkStorageRow, retainRows } from "./callbacks.js";
import { fieldInputs, mergedInput } from "./callback-inputs.js";
import { writableProjection } from "./witness.js";

export function project(
  b: Body,
  v: Value,
  { name, span, nameSpan }: { name: string; span: Span; nameSpan?: Span },
): Value {
  b.world.definitions.inspect(b.scope, nameSpan, v.type);
  const type = v.type.bound ?? v.type;
  const field = type.fields.find((f) => f.name === name);
  if (!field) fail(span, "No field " + name + " on " + typeText(type));
  if (!fieldVisible(field, b.scope.module))
    fail(span, "Field " + name + " is private", "access");
  // Implicit projections from grouped arguments have no field token.
  if (field.decl && nameSpan) {
    b.world.analysis.references.push({
      span: nameSpan,
      definition: field.decl.nameSpan ?? field.decl.span,
    });
  }
  const result = memberType(field, b.types);
  const place = v.place && runtime(span, "lens", "$place", [v.place], { name });
  return {
    type: result,
    ir: runtime(span, "field", result.id, [v.ir], { name }),
    place,
    refinement: v.refinement,
    input: v.input?.fields?.get(name),
    readonlyProjection:
      v.readonlyProjection ??
      (writableProjection(v.type, field) ? undefined : name),
    path: v.path && v.path + "." + segment(name),
  };
}

export function collection(
  b: Body,
  e: Expression<"tuple" | "array" | "range">,
  expected?: Ty,
): Value {
  const { span } = e;
  if (e.kind === "range") {
    const bound =
      expected?.origin?.id === "Range" && !b.unresolved(expected.args[0]!)
        ? expected.args[0]
        : e.start && e.end && numericHint(b, [e.start, e.end]);
    const start = e.start && b.expr(e.start, bound);
    const end = e.end && b.expr(e.end, bound ?? start?.type);
    const element = start?.type ?? end?.type ?? bound ?? b.types.get("i32");
    if (start && end)
      b.relations.check(end.type, start.type, b.scope.module, span);
    if (!["i32", "i64", "f32", "f64"].includes(element.id))
      fail(span, "Range requires numeric bounds");
    const type = b.types.standard("Range", [element]);
    const missing: IR = {
      kind: "literal",
      type: "$missing",
      value: null,
      span,
    };
    return {
      type,
      ir: runtime(
        span,
        "range",
        type.id,
        [start?.ir ?? missing, end?.ir ?? missing],
        { name: e.inclusive ? "inclusive" : "exclusive" },
      ),
      fresh: true,
    };
  }
  const array = e.kind === "array";
  const hints =
    expected?.origin?.id === "Array" || expected?.kind === "tuple"
      ? expected.args
      : [];
  const numeric =
    array && (!hints[0] || b.unresolved(hints[0]))
      ? numericHint(b, e.items)
      : undefined;
  const values = e.items.map((node, i) => {
    const hint = numeric ?? hints[array ? 0 : i];
    const value = b.expr(node, hint);
    return !array && hint && !b.unresolved(hint)
      ? b.coerce(value, hint, node.span)
      : value;
  });
  const element = hints[0] && !b.unresolved(hints[0]) ? hints[0] : undefined;
  if (array && !element && !values.length)
    fail(span, "Cannot infer the element type of an empty array");
  const type = array
    ? b.types.standard("Array", [
        element ??
          b.relations.join(
            values.map((v) => v.type),
            b.scope.module,
            span,
          ),
      ])
    : b.types.tuple(values.map((v) => v.type));
  const items = values.map((v) => {
    if (!array) return snapshot(v);
    const item = type.args[0]!;
    const value = b.coerce(v, item, v.ir.span);
    checkStorageRow(value.type, item, v.ir.span);
    return snapshot(value);
  });
  const input = array
    ? undefined
    : fieldInputs(values.map((v, i) => [String(i), v.input]));
  return {
    type,
    ir: runtime(span, e.kind, type.id, items),
    fresh: true,
    input,
  };
}

export const optionalPayload = (t: Ty): Ty | undefined => {
  const choices = options(t);
  return choices.length === 2 && choices.some((x) => x.id === "None")
    ? choices.find((x) => x.origin?.id === "Some")?.args[0]
    : undefined;
};
export const none = (b: Body, span: Span): Value => ({
  type: b.types.standard("None"),
  ir: runtime(span, "record", "None", [], { names: [] }),
  fresh: true,
});
export function wrapOptional(b: Body, v: Value, type: Ty, span: Span): Value {
  const opt = b.types.optional(type);
  if (b.relations.fits(v.type, opt, b.scope.module)) return { ...v, type: opt };
  const value = b.coerce(v, type, span);
  const present = b.types.standard("Some", [type]);
  return {
    type: opt,
    ir: runtime(span, "record", present.id, [snapshot(value)], {
      names: ["value"],
    }),
    fresh: true,
  };
}

export function optionalAccess(
  b: Body,
  receiver: Expr,
  run: (v: Value) => Value,
): Value {
  const source = b.expr(receiver);
  const type = optionalPayload(source.type);
  if (!type) fail(receiver.span, "Optional chaining requires an Optional");
  const { span } = receiver;
  const items: IR[] = [];
  const value = b.store(source.ir, items);
  const result = run({
    type,
    ir: runtime(span, "field", type.id, [value], { name: "value" }),
  });
  const wrapped = optionalPayload(result.type)
    ? result
    : wrapOptional(b, result, result.type, span);
  items.push(
    select(
      span,
      wrapped.type.id,
      runtime(span, "is", "bool", [value], { name: "None" }),
      none(b, span).ir,
      wrapped.ir,
    ),
  );
  return { type: wrapped.type, ir: block(items, span) };
}

export function unwrap(b: Body, e: Expression<"binary" | "propagate">): Value {
  const { span } = e;
  const fallback = e.kind === "binary";
  const source = b.expr(fallback ? e.left : e.value);
  const payload = optionalPayload(source.type);
  const success = options(source.type).find((t) => t.origin?.id === "Ok");
  const error = options(source.type).find((t) => t.origin?.id === "Err");
  const type = payload ?? success?.args[0];
  if (!type || (!payload && (!error || fallback)))
    fail(
      span,
      "Expected an Optional" +
        (fallback ? " for ??" : " or Result to propagate"),
    );
  const items: IR[] = [];
  const value = b.store(source.ir, items);
  const found = runtime(span, "field", type.id, [value], { name: "value" });
  let missing: IR;
  let input = source.input;
  let result = type;
  if (fallback) {
    const alternative = b.expr(e.right, type);
    const converted = b.coerce(alternative, type, e.right.span);
    // The fallback may introduce its own effects even when the stored
    // callback row was open. A pure fallback contributes no requirements.
    input = mergedInput([{ type, input }, alternative]);
    result = retainRows(b.types, type, [type, converted.type]);
    missing = converted.ir;
  } else {
    const result = b.owner.fn.result;
    if (!result) fail(span, "Propagation requires an explicit return type");
    const failure = options(result).find((t) =>
      payload ? t.id === "None" : t.origin?.id === "Err",
    );
    if (
      !failure ||
      (payload
        ? !optionalPayload(result)
        : !options(result).some((t) => t.origin?.id === "Ok"))
    )
      fail(
        span,
        "Propagation requires a compatible " +
          (payload ? "Optional" : "Result") +
          " return type",
      );
    let ret = value;
    if (!payload && error && !same(error, failure)) {
      const from = error.args[0]!;
      const field = runtime(span, "field", from.id, [value], { name: "error" });
      const data = b.coerce(
        { type: from, ir: field },
        failure.args[0]!,
        span,
      ).ir;
      ret = runtime(span, "record", failure.id, [data], { names: ["error"] });
    }
    missing = lexicalExit(b, "return", span, { type: result, ir: ret });
  }
  const test = runtime(span, "is", "bool", [value], {
    name: payload ? "None" : error!.id,
  });
  items.push(select(span, result.id, test, missing, found));
  return { type: result, ir: block(items, span), input };
}
