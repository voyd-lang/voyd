import type { ArraySlot, Artifact, ScalarSlot, Signature } from "./abi.js";

export type ScalarShape =
  | { type: ScalarSlot["type"]; index: number }
  | { type: string; vector: number }
  | { type: string; fields: { name: string; value: ScalarShape }[] };

type ArrayInput = ArraySlot & { type: string; element: ScalarShape };
/** Version 1 covers a nullary or unary callback returning a scalar or a
 * finite tree of public, required scalar fields. The host and compiler
 * derive the same traversal from the original signature. Optional fields,
 * recursion and custom DTOs keep the existing conversion protocol. */
export function scalarPlan(
  types: Artifact["types"],
  signature: Signature,
  captures: number,
) {
  if (signature.suspending || signature.effects.length) return;
  const plan = requestPlan(types, signature, captures);
  return plan?.arrays.length ? undefined : plan;
}

/** Arrays can occur inside the input tree. Each element is itself a fixed
 * scalar tree. Do not expose any internal collection or record layout. */
export function requestPlan(
  types: Artifact["types"],
  signature: Signature,
  captures: number,
) {
  const { params, result } = signature;
  const arity = params.length - captures;
  if (arity !== 0 && arity !== 1) return;
  const inputs: ScalarSlot[] = [];
  const results: ScalarSlot[] = [];
  const arrays: ArrayInput[] = [];
  const input = arity
    ? shape({ types, root: params[captures]!, slots: inputs, arrays })
    : undefined;
  if (arity && !input) return;
  const output = shape({ types, root: result, slots: results });
  if (!output) return;
  return { input, output, inputs, results, arrays };
}

function shape({
  types,
  root,
  slots,
  arrays,
}: {
  types: Artifact["types"];
  root: string;
  slots: ScalarSlot[];
  arrays?: ArrayInput[];
}) {
  // Bound both generated code and work on recursive or shared schemas.
  let budget = 64;
  function visit(
    type: string,
    path: string[],
    output: ScalarSlot[],
  ): ScalarShape | undefined {
    if (--budget < 0 || path.length > 8) return;
    if (type === "i32" || type === "bool" || type === "f32" || type === "f64")
      return { type, index: output.push({ path, type }) - 1 };
    if (!Object.hasOwn(types, type)) return;
    const info = types[type]!;
    if (info.custom) return;
    if (
      arrays &&
      slots === output &&
      info.kind === "builtin" &&
      info.name === "Array" &&
      info.args?.length === 1
    ) {
      const fields: ScalarSlot[] = [];
      const element = visit(info.args[0]!, [], fields);
      if (!element) return;
      return { type, vector: arrays.push({ type, path, fields, element }) - 1 };
    }
    if (
      (info.kind !== "record" && info.kind !== "object") ||
      !info.fields?.length
    )
      return;
    const fields: { name: string; value: ScalarShape }[] = [];
    for (const field of info.fields) {
      if (field.private || field.optional) return;
      const value = visit(field.type, [...path, field.name], output);
      if (!value) return;
      fields.push({ name: field.name, value });
    }
    return { type, fields };
  }
  return visit(root, [], slots);
}
