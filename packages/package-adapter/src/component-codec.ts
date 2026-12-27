import type {
  VoydDtoFieldSchema as Field,
  VoydDtoSchema as Schema,
} from "./adapter.js";
import { witName } from "./wit.js";

// Resolve field names, variant arms and scalar checks once per interface.
// Jco uses camelCase records, {tag,val} variants and typed numeric lists.
export const jsName = (name: string) =>
  witName(name).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

export class Transfer {
  private remaining = 64 * 1024 * 1024;
  take(bytes: number) {
    this.remaining -= bytes;
    if (this.remaining < 0)
      throw new RangeError("Portable adapter transfer too large");
  }
}

type Convert = (value: unknown, budget: Transfer) => unknown;
type Fields = Record<string, unknown>;
const encoder = new TextEncoder();
const object = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function codec(type: Schema, lower: boolean): Convert {
  const fail = (): never => {
    throw new TypeError("Invalid portable adapter " + type.kind);
  };
  switch (type.kind) {
    case "void":
      return (v) => (v === undefined ? v : fail());
    case "bool":
      return (v) => (typeof v === "boolean" ? v : fail());
    case "i32":
      return (v) => (typeof v === "number" && (v | 0) === v ? v : fail());
    case "u32":
      return (v) => (typeof v === "number" && v >>> 0 === v ? v : fail());
    case "u64":
      return (v) =>
        typeof v === "bigint" && BigInt.asUintN(64, v) === v ? v : fail();
    case "i64":
      return (v) =>
        typeof v === "bigint" && BigInt.asIntN(64, v) === v ? v : fail();
    case "f32":
    case "f64":
      return (v) => (typeof v === "number" ? v : fail());
    case "string":
      return (v, budget) => {
        if (typeof v !== "string" || !v.isWellFormed()) return fail();
        budget.take(
          /^[\x00-\x7f]*$/.test(v) ? v.length : encoder.encode(v).length,
        );
        return v;
      };
    case "bytes":
      return (v, budget) => {
        if (!(v instanceof Uint8Array)) return fail();
        budget.take(v.byteLength);
        return v;
      };
    case "array": {
      const element = codec(type.element, lower);
      const numeric = typedList(type.element.kind);
      return (v, budget) => {
        if (!lower && numeric && v instanceof numeric) {
          budget.take(v.byteLength);
          return [...v];
        }
        if (!Array.isArray(v)) return fail();
        budget.take(v.length * (numeric?.BYTES_PER_ELEMENT ?? 1));
        if (lower && numeric) {
          const out = new numeric(v.length);
          for (let i = 0; i < v.length; i++)
            out[i] = element(v[i], budget) as number | bigint;
          return out;
        }
        return v.map((item) => element(item, budget));
      };
    }
    case "record":
      if (!type.fields.length)
        return lower
          ? (v) => (object(v) && !Object.keys(v).length ? "unit" : fail())
          : (v) => (v === "unit" ? {} : fail());
      return fields(type.fields, lower);
    case "union": {
      const cases = new Map(
        type.variants.map((v) => {
          const tag = witName(v.name);
          const convert = fields(v.fields, lower, lower);
          const transform = lower
            ? (v: Fields, b: Transfer) => {
                const val = convert(v, b);
                return vHasPayload ? { tag, val } : { tag };
              }
            : (v: Fields, b: Transfer) => ({
                $variant: vName,
                ...convert(vHasPayload ? v.val : {}, b),
              });
          const vHasPayload = !!v.fields.length;
          const vName = v.name;
          return [lower ? v.name : tag, transform] as const;
        }),
      );
      return (v, budget) => {
        if (!object(v)) return fail();
        const tag = lower ? v.$variant : v.tag;
        const transform = typeof tag === "string" && cases.get(tag);
        return transform ? transform(v, budget) : fail();
      };
    }
  }
}

function fields(members: readonly Field[], lower: boolean, tagged = false) {
  const entries = members.map(({ name, optional, schema }) => ({
    source: lower ? name : jsName(name),
    target: lower ? jsName(name) : name,
    convert: codec(schema, lower),
    optional,
  }));
  return (value: unknown, budget: Transfer): Fields => {
    if (!object(value)) throw new TypeError("Expected portable adapter record");
    let count = tagged ? 1 : 0;
    // Jco reads optional properties directly. Absent keys such as
    // "constructor" must not resolve to members of Object.prototype.
    const result: Fields = lower ? Object.create(null) : {};
    for (const { source, target, convert, optional } of entries) {
      if (!Object.hasOwn(value, source)) {
        if (optional) continue;
        throw new TypeError("Missing portable field " + source);
      }
      ++count;
      const field = value[source];
      if (!lower && optional && field === undefined) continue;
      const item = convert(field, budget);
      if (target === "__proto__")
        Object.defineProperty(result, target, {
          value: item,
          enumerable: true,
        });
      else result[target] = item;
    }
    if (Object.keys(value).length !== count)
      throw new TypeError("Unexpected portable adapter field");
    return result;
  };
}

export function typedList(kind: string) {
  switch (kind) {
    case "i32":
      return Int32Array;
    case "i64":
      return BigInt64Array;
    case "u32":
      return Uint32Array;
    case "u64":
      return BigUint64Array;
    case "f32":
      return Float32Array;
    case "f64":
      return Float64Array;
  }
}
