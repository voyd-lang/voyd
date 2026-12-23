import { record, typeOf, variant } from "../values.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";
import type { Plan, Scalar } from "./plan.js";

type WirePlan = Exclude<Plan, { kind: "custom" }>;

/** Peel one DataValue node. The typed traversal owns the child conversions. */
export function unpack(plan: WirePlan, input: unknown, path: string): unknown {
  const expected = kind(plan);
  const actual = typeOf(input);
  if (actual !== expected)
    throw new VoydDataError({
      category: "TypeMismatch",
      path,
      expected,
      actual,
    });

  const data = input as Record<string, unknown>;
  if (plan.kind === "primitive")
    return plan.scalar === "void" ? null : data.value;
  if (plan.kind === "array" || plan.kind === "tuple") return data.values;
  if (!Array.isArray(data.fields))
    mismatch(path, "Array<DataField>", data.fields);
  const fields = Object.create(null);
  if (plan.kind === "union") fields.$variant = data.name;
  for (const field of data.fields) {
    if (typeof field?.name !== "string") mismatch(path, "DataField", field);
    if (Object.hasOwn(fields, field.name))
      throw new VoydDataError({
        category: "DuplicateField",
        path: fieldPath(path, field.name),
        expected: "a unique field",
        actual: field.name,
      });
    fields[field.name] = field.value;
  }
  return fields;
}

/** Child values have already been converted to DataValues by this point. */
export function pack(plan: WirePlan, output: unknown) {
  const name = kind(plan);
  if (plan.kind === "primitive") {
    return plan.scalar === "void"
      ? variant(name)
      : variant(name, { value: output });
  }
  if (plan.kind === "array" || plan.kind === "tuple")
    return variant(name, { values: output });
  const data = output as Record<string, unknown>;
  const fields = Object.entries(data)
    .filter(([key]) => key !== "$variant")
    .map(([name, value]) => record("DataField", { name, value }));
  return plan.kind === "union"
    ? variant(name, { name: data.$variant, fields })
    : variant(name, { fields });
}

function kind(plan: WirePlan): string {
  switch (plan.kind) {
    case "primitive":
      return kinds[plan.scalar];
    case "array":
    case "tuple":
      return "DataArray";
    case "record":
      return "DataObject";
    case "union":
      return "DataVariant";
  }
}

const kinds: Record<Scalar, string> = {
  void: "DataNull",
  bool: "DataBool",
  i32: "DataI32",
  i64: "DataI64",
  f32: "DataF32",
  f64: "DataF64",
  String: "DataString",
  Bytes: "DataBytes",
};
