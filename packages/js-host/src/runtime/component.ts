import type { Operation } from "@voyd-lang/lib/abi.js";
import {
  MAX_DATA_DEPTH,
  planFor,
  type Plan,
  type RecordPlan,
} from "@voyd-lang/lib/data-plan.js";
import type { ValueExports } from "@voyd-lang/lib/wasm-exports.js";
import type { VoydExternalFunction } from "@voyd-lang/package-adapter";
import type { Bridge } from "./bridge.js";
import { readBytes } from "./byte-transfer.js";

type Convert = (value: unknown) => unknown;
type Fields = Record<string, unknown>;
export type ComponentCall = (
  method: VoydExternalFunction,
  args: unknown,
) => unknown;

/** Specialize the GC side once per instance and call site. The component
 * codec owns the checked public DTO ↔ Jco conversion. No general-purpose
 * object graph, host handles or branded values are needed here. */
export function bindComponent(
  bridge: Bridge,
  w: ValueExports,
  op: Operation,
): ComponentCall | null {
  const resolve = (id: string) => planFor(bridge.artifact.types, id);
  const params = op.params.map(resolve);
  const result = resolve(op.result);
  // User codecs can reenter Voyd. Keep their existing context and error paths.
  if (![...params, result].every((plan) => supported(plan, 0))) return null;
  const lower = params.map((plan) => reader(plan));
  const lift = writer(result);
  return (method, vector) => {
    if (w.$len(vector) !== lower.length)
      throw new TypeError("Unexpected component arity");
    const args = lower.map((read, i) => read(w.$at(vector, i)));
    return lift(method.apply({}, args as never[]));
  };

  function reader(plan: Plan): Convert {
    switch (plan.kind) {
      case "primitive": {
        const scalar = plan.scalar;
        switch (scalar) {
          case "void":
            throw new TypeError("Unexpected void argument");
          case "bool":
            return (value) => !!w["$unbox.bool"](value);
          case "Bytes":
            return (value) => readBytes(w, value);
          case "String":
            return (value) => decoder.decode(readBytes(w, value));
          default:
            return w[`$unbox.${scalar}`];
        }
      }
      case "array": {
        const read = reader(plan.element);
        return (value) => {
          const items = new Array<unknown>(w.$size(value));
          for (let i = 0; i < items.length; i++)
            items[i] = read(w.$item(value, i));
          return items;
        };
      }
      case "record":
        return readRecord(plan);
      case "union": {
        const variants = plan.variants.map(({ tag, payload }) => ({
          id: payload.id,
          read: readRecord(payload, tag),
        }));
        return (value) => {
          const id = typeName(value);
          const variant = variants.find((v) => matches(id, v.id));
          if (!variant) throw new TypeError("Unexpected component variant");
          return variant.read(value);
        };
      }
      default:
        throw new TypeError("Unsupported component type");
    }
  }

  function typeName(value: unknown) {
    return bridge.artifact.strings[w.$type(value)];
  }
  function readRecord(plan: RecordPlan, tag?: string): Convert {
    const fields = plan.fields.map(({ name, type, optional }) => ({
      name,
      token: bridge.token(name),
      optional,
      read: reader(type),
    }));
    return (value) => {
      if (plan.nominal && !matches(typeName(value), plan.id))
        throw new TypeError("Unexpected component record");
      const out: Fields = Object.create(null);
      if (tag !== undefined) out.$variant = tag;
      const keys = w.$keys(value),
        values = w.$values(value);
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i];
        // Structural records may be wider or have a different field order.
        let index = i;
        if (w["$unbox.i32"](w.$at(keys, i)) !== field.token) {
          const n = w.$len(keys);
          index = 0;
          while (
            index < n &&
            w["$unbox.i32"](w.$at(keys, index)) !== field.token
          )
            ++index;
          if (index === n)
            throw new TypeError("Missing component field " + field.name);
        }
        let item = w.$at(values, index);
        if (field.optional) {
          const name = typeName(item);
          if (name === "None") continue;
          if (name !== "Some" && !name.startsWith("Some<"))
            throw new TypeError("Unexpected optional field");
          item = w.$at(w.$values(item), 0);
        }
        out[field.name] = field.read(item);
      }
      return out;
    };
  }

  function writer(plan: Plan): Convert {
    switch (plan.kind) {
      case "primitive": {
        const scalar = plan.scalar;
        switch (scalar) {
          case "void":
            return () => null;
          case "bool":
            return (value) => w["$box.bool"](Number(value));
          case "Bytes":
          case "String":
            return (value) => bridge.pack(value, scalar);
          case "i64":
            return (value) => w["$box.i64"](value as bigint);
          default: {
            const box = w[`$box.${scalar}`];
            return (value) => box(value as number);
          }
        }
      }
      case "array": {
        const token = bridge.token(plan.id),
          write = writer(plan.element);
        return (value) => {
          const items = value as unknown[];
          const vec = w.$vec(items.length);
          for (let i = 0; i < items.length; i++)
            w.$put(vec, i, write(items[i]));
          return w.$array(token, vec);
        };
      }
      case "record": {
        const token = bridge.token(plan.id);
        const fields = plan.fields.map(({ name, type, optional }) => {
          const write = writer(type);
          return {
            name,
            key: bridge.token(name),
            write: optional ? option(type, write) : write,
          };
        });
        return (value) => {
          const keys = w.$vec(fields.length),
            values = w.$vec(fields.length);
          for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            w.$put(keys, i, w["$box.i32"](field.key));
            w.$put(
              values,
              i,
              field.write(
                Object.hasOwn(value as Fields, field.name)
                  ? (value as Fields)[field.name]
                  : undefined,
              ),
            );
          }
          return w.$record(token, keys, values);
        };
      }
      case "union": {
        const variants = new Map(
          plan.variants.map(({ tag, payload }) => [tag, writer(payload)]),
        );
        return (value) => {
          const write = variants.get((value as Fields).$variant as string);
          if (!write) throw new TypeError("Unexpected component variant");
          return write(value);
        };
      }
      default:
        throw new TypeError("Unsupported component type");
    }
  }

  function option(type: Plan, write: Convert): Convert {
    const some = bridge.token(`Some<${type.id}>`),
      none = bridge.token("None"),
      key = bridge.token("value");
    return (item) => {
      if (item === undefined) return w.$record(none, w.$vec(0), w.$vec(0));
      const keys = w.$vec(1),
        values = w.$vec(1);
      w.$put(keys, 0, w["$box.i32"](key));
      w.$put(values, 0, write(item));
      return w.$record(some, keys, values);
    };
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const matches = (tag: string, id: string) =>
  tag === id ||
  ((tag === "Some" || tag === "Ok" || tag === "Err") &&
    id.startsWith(tag + "<"));

function supported(plan: Plan, depth: number): boolean {
  if (depth > MAX_DATA_DEPTH) return false;
  switch (plan.kind) {
    case "primitive":
      return true;
    case "array":
      return supported(plan.element, depth + 1);
    case "record":
      return plan.fields.every((f) => supported(f.type, depth + 1));
    case "union":
      return plan.variants.every(
        (v) => !v.wrapped && supported(v.payload, depth),
      );
    default:
      return false;
  }
}
