import type { Operation } from "@voyd-lang/lib/abi.js";
import {
  MAX_DATA_DEPTH,
  planFor,
  type Plan,
  type RecordPlan,
} from "@voyd-lang/lib/data-plan.js";
import type { ValueExports } from "@voyd-lang/lib/wasm-exports.js";
import { witName } from "@voyd-lang/package-adapter";
import {
  codec,
  jsName,
  Transfer,
  typedList,
  type ComponentInvoke,
} from "@voyd-lang/package-adapter/runtime";
import type { Bridge } from "./bridge.js";
import { readBytes } from "./byte-transfer.js";

type Convert = (value: unknown, budget: Transfer) => unknown;
type Fields = Record<string, unknown>;
export type ComponentCall = (invoke: ComponentInvoke, args: unknown) => unknown;

/** Compile direct GC ↔ Jco projections once per instance and call site.
 * No public DTO, host handle or provider identity is stored in the plan. */
export function bindComponent(
  bridge: Bridge,
  w: ValueExports,
  op: Operation,
): ComponentCall | null {
  if (!w.$recordField || !w.$unit || !w.$record1) return null;
  const { $recordField: fieldAt, $unit: unit, $record1: single } = w;
  const resolve = (id: string) => planFor(bridge.artifact.types, id);
  const params = op.params.map(resolve);
  const result = resolve(op.result);
  // User codecs can reenter Voyd. Keep their existing context and error paths.
  if (![...params, result].every((plan) => supported(plan, 0))) return null;
  const lower = params.map(reader);
  const lift = writer(result);
  return (invoke, vector) => {
    if (w.$len(vector) !== lower.length)
      throw new TypeError("Unexpected component arity");
    const budget = new Transfer();
    const args = lower.map((read, i) => read(w.$at(vector, i), budget));
    return lift(invoke(args), new Transfer());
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
          case "u32":
            return (value) => w["$unbox.i32"](value) >>> 0;
          case "u64":
            return (value) => BigInt.asUintN(64, w["$unbox.i64"](value));
          case "Bytes":
          case "String":
            return (value, budget) => {
              budget.take(w.$byteLen(value));
              const bytes = readBytes(w, value);
              return scalar === "Bytes" ? bytes : decoder.decode(bytes);
            };
          default:
            return w[`$unbox.${scalar}`];
        }
      }
      case "array": {
        const read = reader(plan.element);
        const numeric = typedList(plan.element.id);
        return (value, budget) => {
          const n = w.$size(value);
          budget.take(n * (numeric?.BYTES_PER_ELEMENT ?? 1));
          const items = numeric ? new numeric(n) : new Array<unknown>(n);
          for (let i = 0; i < n; i++)
            items[i] = read(w.$item(value, i), budget);
          return items;
        };
      }
      case "record":
        return readRecord(plan);
      case "union": {
        const variants = plan.variants.map(({ tag, payload }) => ({
          id: payload.id,
          tag: witName(tag),
          read: payload.fields.length ? readRecord(payload) : null,
        }));
        return (value, budget) => {
          const id = typeName(value);
          const variant = variants.find((v) => matches(id, v.id));
          if (!variant) throw new TypeError("Unexpected component variant");
          const { tag, read } = variant;
          return read ? { tag, val: read(value, budget) } : { tag };
        };
      }
      default:
        throw new TypeError("Unsupported component type");
    }
  }

  function typeName(value: unknown) {
    return bridge.artifact.strings[w.$type(value)];
  }

  function readRecord(plan: RecordPlan): Convert {
    const fields = plan.fields.map(({ name, type, optional }) => ({
      name: jsName(name),
      token: bridge.token(name),
      optional,
      read: reader(type),
    }));
    return (value, budget) => {
      if (plan.nominal && !matches(typeName(value), plan.id))
        throw new TypeError("Unexpected component record");
      if (!fields.length) return "unit";
      const out: Fields = Object.create(null);
      for (const field of fields) {
        let item = fieldAt(value, field.token);
        if (field.optional) {
          const name = typeName(item);
          if (name === "None") continue;
          if (name !== "Some" && !name.startsWith("Some<"))
            throw new TypeError("Unexpected optional field");
          item = w.$at(w.$values(item), 0);
        }
        out[field.name] = field.read(item, budget);
      }
      return out;
    };
  }

  function writer(plan: Plan): Convert {
    switch (plan.kind) {
      case "primitive": {
        const { scalar } = plan;
        const kind =
          scalar === "Bytes"
            ? "bytes"
            : scalar === "String"
              ? "string"
              : scalar;
        const check = codec({ kind }, false);
        return (value, budget) => bridge.pack(check(value, budget), scalar);
      }
      case "array": {
        const token = bridge.token(plan.id),
          write = writer(plan.element);
        const numeric = typedList(plan.element.id);
        return (value, budget) => {
          if (numeric ? !(value instanceof numeric) : !Array.isArray(value))
            throw new TypeError("Expected component list");
          const items = value as ArrayLike<unknown>;
          budget.take(items.length * (numeric?.BYTES_PER_ELEMENT ?? 1));
          const vec = w.$vec(items.length);
          for (let i = 0; i < items.length; i++)
            w.$put(vec, i, write(items[i], budget));
          return w.$array(token, vec);
        };
      }
      case "record":
        return writeRecord(plan);
      case "union": {
        const variants = new Map(
          plan.variants.map(({ tag, payload }) => [
            witName(tag),
            writeRecord(payload, true),
          ]),
        );
        return (value, budget) => {
          const { tag, val } = value as Fields;
          const write = variants.get(tag as string);
          if (!write) throw new TypeError("Unexpected component variant");
          return write(val, budget);
        };
      }
      default:
        throw new TypeError("Unsupported component type");
    }
  }

  function writeRecord(plan: RecordPlan, variant = false): Convert {
    const token = bridge.token(plan.id);
    const fields = plan.fields.map(({ name, type, optional }) => {
      const write = writer(type);
      return {
        name: jsName(name),
        key: bridge.token(name),
        write: optional ? option(type, write) : write,
      };
    });
    if (!fields.length)
      return (value) => {
        if (value !== (variant ? undefined : "unit"))
          throw new TypeError("Invalid empty record");
        return unit(token);
      };
    // The record ABI treats field names as immutable. Keep one key
    // vector per output type in this instance, never shared with a provider.
    const keys = w.$vec(fields.length);
    fields.forEach((field, i) => w.$put(keys, i, w["$box.i32"](field.key)));
    return (value, budget) => {
      const record = value as Fields;
      const values = w.$vec(fields.length);
      for (let i = 0; i < fields.length; i++) {
        const { name, write } = fields[i];
        const field = Object.hasOwn(record, name) ? record[name] : undefined;
        w.$put(values, i, write(field, budget));
      }
      return w.$record(token, keys, values);
    };
  }

  function option(type: Plan, write: Convert): Convert {
    const some = bridge.token(`Some<${type.id}>`),
      none = bridge.token("None"),
      key = bridge.token("value");
    return (item, budget) =>
      item === undefined ? unit(none) : single(some, key, write(item, budget));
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
