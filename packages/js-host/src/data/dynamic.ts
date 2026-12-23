import { brand, record, typeOf, variant } from "../values.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";
import type { Plan, Scalar } from "./plan.js";

type WirePlan = Exclude<Plan, { kind: "custom" }>;

/** Peel one DataValue node. The typed traversal owns the child conversions. */
export function unpack(
  plan: WirePlan,
  input: unknown,
  { path, json }: { path: string; json: boolean },
): unknown {
  const expected = kind(plan);
  const actual = typeOf(input);
  if (actual !== expected && !(json && compatibleJson(plan, actual)))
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
  if (plan.kind === "union" && actual === "DataVariant")
    fields.$variant = data.name;
  for (const field of data.fields) {
    if (typeof field?.name !== "string") mismatch(path, "DataField", field);
    if (Object.hasOwn(fields, field.name))
      throw new VoydDataError({
        category: "DuplicateField",
        path: fieldPath(path, field.name),
        expected: "a unique field",
        actual: field.name,
      });
    fields[field.name] =
      json &&
      plan.kind === "union" &&
      field.name === "$variant" &&
      typeOf(field.value) === "DataString"
        ? field.value.value
        : field.value;
  }
  return fields;
}

/** Child values have already been converted to DataValues by this point. */
export function pack(plan: WirePlan, output: unknown, json: boolean) {
  const name = kind(plan);
  if (plan.kind === "primitive") {
    if (json && (plan.scalar === "i64" || plan.scalar === "Bytes")) {
      return variant("DataString", { value: output });
    }
    return plan.scalar === "void"
      ? variant(name)
      : variant(name, { value: output });
  }
  if (plan.kind === "array" || plan.kind === "tuple")
    return variant(name, {
      values: brand(output as unknown[], "Array<DataValue>"),
    });
  const data = output as Record<string, unknown>;
  const fields = brand(
    Object.entries(data)
      .filter(([key]) => plan.kind !== "union" || key !== "$variant")
      .map(([name, value]) => record("DataField", { name, value })),
    "Array<DataField>",
  );
  if (json && plan.kind === "union") {
    fields.unshift(
      record("DataField", {
        name: "$variant",
        value: variant("DataString", { value: data.$variant }),
      }),
    );
    return variant("DataObject", { fields });
  }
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

function compatibleJson(plan: WirePlan, actual: string): boolean {
  if (plan.kind === "union") return actual === "DataObject";
  if (plan.kind !== "primitive") return false;
  switch (plan.scalar) {
    case "Bytes":
      return actual === "DataString";
    case "i64":
      return actual === "DataString" || actual === "DataI32";
    case "f32":
    case "f64":
      return ["DataI32", "DataI64", "DataF32", "DataF64"].includes(actual);
    default:
      return false;
  }
}
