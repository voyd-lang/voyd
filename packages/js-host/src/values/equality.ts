import type { FieldInfo, TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Context, Metrics, Primitives } from "../contract.js";
import { typeOf } from "./core.js";
import { SharedCell } from "./ref.js";

export const equalityPrimitives: Primitives = {
  equal: (ctx, site, [left, right]) =>
    equals({ ctx, type: site.types?.[0] ?? site.inputs[0], left, right }),
  hasher_write: (ctx, site, [sink, bytes]) => {
    for (const byte of bytes) {
      if (byte < 0 || byte > 255)
        return ctx.panic(site.span, "Hasher byte is out of range");
      sink.hash = mix(sink.hash, byte);
    }
  },
};

type Comparison = {
  ctx: Context;
  type?: string;
  left: unknown;
  right: unknown;
  key?: boolean;
};

/** Use the static shape for width-subtyped records. A union, in contrast,
 * compares the actual nominal variant and all its fields. */
export function equals({
  ctx,
  type,
  left,
  right,
  key = false,
}: Comparison): boolean {
  if (!isObject(left) || !isObject(right)) {
    return left === right || (key && Number.isNaN(left) && Number.isNaN(right));
  }
  if (left instanceof SharedCell || right instanceof SharedCell)
    return left === right;
  const a = identity(ctx, type, left);
  const b = identity(ctx, type, right);
  if (a !== b) return false;
  const info = ctx.artifact.types[a];
  if (info?.equality) {
    return Boolean(
      ctx.invokeSync({ target: info.equality, captures: [] }, [left, right]),
    );
  }
  if (Array.isArray(left) || left instanceof Uint8Array) {
    if (
      !(Array.isArray(right) || right instanceof Uint8Array) ||
      left.length !== right.length
    )
      return false;
    return left.every((item, i) =>
      equals({
        ctx,
        type: elementType(info, i),
        left: item,
        right: right[i],
        key,
      }),
    );
  }
  const fields = dataFields(info, left);
  if (!info?.fields && fields.length !== Object.keys(right).length)
    return false;
  return fields.every(
    (field) =>
      Object.hasOwn(right, field.name) &&
      equals({
        ctx,
        type: field.type,
        left: payload(left, field),
        right: payload(right, field),
        key,
      }),
  );
}

export function hashKey(
  ctx: Context,
  type: string | undefined,
  value: unknown,
): number {
  if (!isObject(value)) return scalarHash(value);
  if (value instanceof SharedCell) return refHash(ctx.metrics, value);
  const id = identity(ctx, type, value);
  const info = ctx.artifact.types[id];
  if (info?.hash) {
    const sink = { hash: offset };
    ctx.invokeSync({ target: info.hash, captures: [] }, [value, sink]);
    return sink.hash;
  }
  // A custom comparison may ignore arbitrary fields. A single bucket is safe
  // when it supplies no custom hash, while a derived field hash may disagree.
  if (info?.equality) return textHash(id);
  let hash = textHash(id);
  if (Array.isArray(value) || value instanceof Uint8Array) {
    for (let i = 0; i < value.length; ++i) {
      hash = mix(hash, hashKey(ctx, elementType(info, i), value[i]));
    }
    return hash;
  }
  for (const field of dataFields(info, value)) {
    hash = mix(hash, hashKey(ctx, field.type, payload(value, field)));
  }
  return hash;
}

function identity(
  ctx: Context,
  type: string | undefined,
  value: unknown,
): string {
  const info = type ? ctx.artifact.types[type] : undefined;
  if (type && info && info.kind !== "union") return type;
  const actual = typeOf(value);
  return (
    info?.variants?.find(
      (id) => id === actual || id.startsWith(actual + "<"),
    ) ?? actual
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const elementType = (info: TypeInfo | undefined, i: number) =>
  info?.args?.[info.kind === "tuple" ? i : 0];

type Field = Pick<FieldInfo, "name" | "optional"> & { type?: string };

const dataFields = (
  info: TypeInfo | undefined,
  value: Record<string, unknown>,
): Field[] =>
  (info?.kind === "builtin" ? undefined : info?.fields) ??
  Object.keys(value)
    .sort()
    .map((name) => ({ name }));

// An optional field's metadata describes its payload. Both hashing and
// comparison must unwrap it before applying the declared field shape.
function payload(value: Record<string, unknown>, field: Field) {
  const item = value[field.name];
  if (!field.optional) return item;
  return typeOf(item) === "None"
    ? undefined
    : (item as { value: unknown }).value;
}

const offset = 0x811c9dc5;
const mix = (state: number, value: number) =>
  Math.imul(state ^ value, 0x01000193);

function textHash(text: string): number {
  let hash = offset;
  for (let i = 0; i < text.length; ++i) hash = mix(hash, text.charCodeAt(i));
  return hash;
}

function scalarHash(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value)) {
    return Math.imul(value, 0x9e3779b1);
  }
  // JS numeric spelling canonicalizes NaNs and signed zero for map keys.
  return textHash(String(value));
}

type Identities = { refs: WeakMap<SharedCell, number>; next: number };
const byRun = new WeakMap<Metrics, Identities>();

function refHash(run: Metrics, value: SharedCell): number {
  let identities = byRun.get(run);
  if (!identities) {
    identities = { refs: new WeakMap(), next: 1 };
    byRun.set(run, identities);
  }
  const id = identities.refs.get(value);
  if (id !== undefined) return id;
  const next = identities.next++;
  identities.refs.set(value, next);
  return next;
}
