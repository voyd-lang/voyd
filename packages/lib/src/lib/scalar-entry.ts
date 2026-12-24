import type { Artifact, ScalarSlot, Signature } from "./abi.js";

export type ScalarShape =
  | { type: ScalarSlot["type"]; index: number }
  | { type: string; fields: { name: string; value: ScalarShape }[] };

/** Version 1 covers a nullary or unary callback returning a scalar or a
 * finite tree of public, required scalar fields. The host and compiler
 * derive the same traversal from the original signature. Optional fields,
 * recursion and custom DTOs keep the existing conversion protocol. */
export function scalarPlan(
  types: Artifact["types"],
  signature: Signature,
  captures: number,
) {
  const { params, result, suspending, effects } = signature;
  const arity = params.length - captures;
  if (suspending || effects.length || (arity !== 0 && arity !== 1)) return;
  const inputs: ScalarSlot[] = [];
  const results: ScalarSlot[] = [];
  const input = arity ? shape(types, params[captures]!, inputs) : undefined;
  if (arity && !input) return;
  const output = shape(types, result, results);
  if (!output) return;
  return { input, output, inputs, results };
}

function shape(types: Artifact["types"], root: string, slots: ScalarSlot[]) {
  // Bound both generated code and work on recursive or shared schemas.
  let budget = 64;
  function visit(type: string, path: string[]): ScalarShape | undefined {
    if (--budget < 0 || path.length > 8) return;
    if (type === "i32" || type === "bool" || type === "f32" || type === "f64")
      return { type, index: slots.push({ path, type }) - 1 };
    if (!Object.hasOwn(types, type)) return;
    const info = types[type]!;
    if (
      (info.kind !== "record" && info.kind !== "object") ||
      info.custom ||
      !info.fields?.length
    )
      return;
    const fields: { name: string; value: ScalarShape }[] = [];
    for (const field of info.fields) {
      if (field.private || field.optional) return;
      const value = visit(field.type, [...path, field.name]);
      if (!value) return;
      fields.push({ name: field.name, value });
    }
    return { type, fields };
  }
  return visit(root, []);
}
