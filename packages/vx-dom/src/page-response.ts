import type { OperationContract } from "@voyd-lang/js-host";

type Schema = OperationContract["result"];

// Network values must agree with the generated binding before resuming the
// operation. A conversion error at the Wasm boundary would end the app.
export function matchesPageResponse(type: Schema, value: unknown): boolean {
  switch (type.kind) {
    case "void":
      return value == null;
    case "bool":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string" && !/[\ud800-\udfff]/u.test(value);
    case "bytes":
      return value instanceof Uint8Array;
    case "i32":
      return typeof value === "number" && (value | 0) === value;
    case "u32":
      return typeof value === "number" && value >>> 0 === value;
    case "i64":
    case "u64": {
      const n =
        typeof value === "number" && Number.isSafeInteger(value)
          ? BigInt(value)
          : value;
      return (
        typeof n === "bigint" &&
        (type.kind === "i64" ? BigInt.asIntN : BigInt.asUintN)(64, n) === n
      );
    }
    case "f32":
    case "f64":
      return typeof value === "number";
    case "array":
      return (
        Array.isArray(value) &&
        value.every((v) => matchesPageResponse(type.element, v))
      );
    case "record":
    case "union": {
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        value instanceof Uint8Array
      )
        return false;
      const record = value as Record<string, unknown>;
      const fields =
        type.kind === "record"
          ? type.fields
          : type.variants.find((v) => v.name === record.$variant)?.fields;
      if (!fields) return false;
      let count = type.kind === "union" ? 1 : 0;
      for (const field of fields) {
        if (field.optional && !Object.hasOwn(record, field.name)) continue;
        if (
          !Object.hasOwn(record, field.name) ||
          !matchesPageResponse(field.schema, record[field.name])
        )
          return false;
        count++;
      }
      return Object.keys(record).length === count;
    }
  }
}
