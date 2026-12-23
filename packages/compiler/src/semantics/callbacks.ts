import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { distinct, same, type Ty, type Types } from "./types.js";

/** An omitted callback row is polymorphic. Preserve requirements even if
 * the callback arrives through a tuple, a projection or another callback. */
export function retainRows(types: Types, target: Ty, sources: Ty[]): Ty {
  const actual = sources.filter((t) => t.id !== "never");
  if (!actual.length) return target;
  if (target.fn && actual.every((t) => t.fn)) {
    const result = retainRows(
      types,
      target.fn.result,
      actual.map((t) => t.fn!.result),
    );
    const inferred = !target.fn.row || target.fn.row.open;
    const first = actual[0]!;
    const required = target.fn.row?.types ?? [];
    if (
      inferred &&
      required.every((cap) => first.fn!.row?.types.some((t) => same(t, cap))) &&
      same(first.fn!.result, result) &&
      actual.every((t) => t === first)
    )
      return first;
    if (!inferred && same(result, target.fn.result)) return target;
    const row = inferred
      ? {
          types: distinct([
            ...required,
            ...actual.flatMap((t) => t.fn!.row?.types ?? []),
          ]),
          open: false,
        }
      : target.fn.row;
    return types.function({ ...target.fn, result, row });
  }
  if (target.kind === "tuple" && actual.every((t) => t.kind === "tuple")) {
    const args = target.args.map((t, i) =>
      retainRows(
        types,
        t,
        actual.map((s) => s.args[i]!),
      ),
    );
    if (args.some((a, i) => !same(a, target.args[i]!)))
      return types.tuple(args);
  }
  if (target.kind === "record") {
    let changed = false;
    const fields = target.fields.map((f) => {
      const values = actual.flatMap((t) =>
        t.fields
          .filter((field) => field.name === f.name)
          .map((field) => field.type),
      );
      const type = retainRows(types, f.type, values);
      if (!same(type, f.type)) changed = true;
      return { ...f, type };
    });
    if (changed) return types.record(fields);
  }
  return target;
}

/** A fixed field or container slot is shared by potentially unrelated
 * producers and consumers. It cannot specialize itself to the row of the
 * last writer. Require a bound that every reader can see. */
export function checkStorageRow(source: Ty, target: Ty, span: Span) {
  if (source.id === "never" || same(source, target)) return;
  if (target.fn && source.fn) {
    if (
      (!target.fn.row || target.fn.row.open) &&
      source.fn.row?.types.some(
        (t) => !target.fn!.row?.types.some((other) => same(t, other)),
      )
    )
      fail(
        span,
        "Storing this callback requires an explicit effect row for " +
          source.fn.row.types.map((t) => t.name).join(", "),
        "effect",
      );
    checkStorageRow(source.fn.result, target.fn.result, span);
  }
  if (target.kind === "tuple" || target.kind === "record") {
    for (const field of target.fields) {
      const found = source.fields.find((f) => f.name === field.name);
      if (found) checkStorageRow(found.type, field.type, span);
    }
  }
}

/** Dynamic calls lack a statically selected body to specialize. A callback
 * parameter with an open row may forward the supplied requirements. */
export function forwardCallback(
  b: Body,
  {
    type,
    callable,
    input,
    inputs,
  }: Pick<import("./ir.js").Value, "type" | "callable" | "input"> & {
    inputs?: import("./callback-inputs.js").Arguments;
  },
  span: Span,
) {
  const implementation = callable?.implementation;
  if (implementation) b.forward(implementation, span, { via: input, inputs });
  const row =
    type.fn?.row?.types.filter((t) => !implementation?.needs.has(t.id)) ?? [];
  b.require(row, span, { via: input });
  return { fn: implementation, row };
}
