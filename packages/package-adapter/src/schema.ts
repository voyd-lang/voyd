/** Transport types shared by generated bindings and host adapters. */
export type VoydDtoSchema =
  | {
      kind:
        | "bool"
        | "i32"
        | "i64"
        | "u32"
        | "u64"
        | "f32"
        | "f64"
        | "void"
        | "string"
        | "bytes";
    }
  | { kind: "array"; element: VoydDtoSchema }
  | { kind: "record"; fields: readonly VoydDtoFieldSchema[] }
  | { kind: "union"; variants: readonly VoydDtoVariantSchema[] };

export type VoydDtoFieldSchema = {
  name: string;
  schema: VoydDtoSchema;
  optional?: boolean;
};

export type VoydDtoVariantSchema = {
  name: string;
  fields: readonly VoydDtoFieldSchema[];
};

/** Validate JavaScript descriptors while establishing a fixed property order
 * for fingerprints. Preserve declaration order within fields and variants. */
export function canonicalSchema(root: VoydDtoSchema): VoydDtoSchema {
  const active = new Set<VoydDtoSchema>();
  const schema = (value: VoydDtoSchema): VoydDtoSchema => {
    if (active.has(value)) throw new TypeError("Recursive adapter schema");
    active.add(value);
    const result = describe(value);
    active.delete(value);
    return result;
  };
  const fields = (input: readonly VoydDtoFieldSchema[]) =>
    named(input).map(({ name, schema: type, optional }) => {
      if (optional !== undefined && typeof optional !== "boolean") {
        throw new TypeError(`Expected a boolean optional flag for ${name}`);
      }
      return { name, schema: schema(type), optional };
    });
  const describe = (value: VoydDtoSchema): VoydDtoSchema => {
    switch (value?.kind) {
      case "bool":
      case "i32":
      case "i64":
      case "u32":
      case "u64":
      case "f32":
      case "f64":
      case "void":
      case "string":
      case "bytes":
        return { kind: value.kind };
      case "array":
        return { kind: "array", element: schema(value.element) };
      case "record":
        return { kind: "record", fields: fields(value.fields) };
      case "union":
        return {
          kind: "union",
          variants: named(value.variants).map((variant) => ({
            name: variant.name,
            fields: fields(variant.fields),
          })),
        };
      default:
        throw new TypeError("Unsupported adapter schema");
    }
  };
  return schema(root);
}

const named = <T extends { name: string }>(entries: readonly T[]) => {
  if (!Array.isArray(entries))
    throw new TypeError(
      "Expected an ordered list of adapter fields or variants",
    );
  const names = new Set<string>();
  for (const { name } of entries) {
    if (typeof name !== "string" || !name || names.has(name)) {
      throw new TypeError(
        `Expected unique adapter field or variant names, found ${name}`,
      );
    }
    names.add(name);
  }
  return entries;
};
