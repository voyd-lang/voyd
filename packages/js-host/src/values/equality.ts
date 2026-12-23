import type { FieldInfo, TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Context, Metrics, Primitives } from "../contract.js";
import { typeOf } from "./core.js";
import { SharedCell } from "./ref.js";

export const equalityPrimitives: Primitives = {
  equal: (ctx, site, [left, right]) =>
    equals({ ctx, type: site.types?.[0] ?? site.inputs[0], left, right }),
  hash_value: (ctx, site, [value, sink]) => {
    sink.hash = mix(
      sink.hash,
      hashKey(ctx, site.types?.[0] ?? site.inputs[0], value),
    );
  },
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

/** Traversals hold one cursor per enclosing value. Deep user data must not
 * consume the host call stack. Each child is visited in declaration order. */
export function equals(comparison: Comparison): boolean {
  const root = compareNode(comparison);
  if (typeof root === "boolean") return root;
  const stack = [root];
  while (stack.length) {
    const { members, right } = stack[stack.length - 1]!;
    if (!members.advance()) {
      stack.pop();
      continue;
    }
    if (!members.has(right)) return false;
    const next = compareNode({
      ctx: comparison.ctx,
      key: comparison.key,
      type: members.type,
      left: members.read(),
      right: members.read(right),
    });
    if (next === false) return false;
    if (next !== true) stack.push(next);
  }
  return true;
}

export function hashKey(
  ctx: Context,
  type: string | undefined,
  value: unknown,
): number {
  const root = hashNode(ctx, type, value);
  if (typeof root === "number") return root;
  const stack = [root];
  while (true) {
    const current = stack[stack.length - 1]!;
    const { members } = current;
    if (members.advance()) {
      const next = hashNode(ctx, members.type, members.read());
      if (typeof next === "number") current.hash = mix(current.hash, next);
      else stack.push(next);
      continue;
    }
    // Fold a completed child into its parent exactly once.
    stack.pop();
    const parent = stack.at(-1);
    if (!parent) return current.hash;
    parent.hash = mix(parent.hash, current.hash);
  }
}

function compareNode({ ctx, type, left, right, key = false }: Comparison) {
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
  const members = new Members(left, info);
  return members.matches(right) ? { members, right } : false;
}

function hashNode(ctx: Context, type: string | undefined, value: unknown) {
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
  const hash = textHash(id);
  return info?.equality ? hash : { hash, members: new Members(value, info) };
}

/** Width-subtyped records use the declared shape. Unions use the actual
 * nominal variant, including its concrete type arguments. */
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

const indexed = (value: unknown): value is unknown[] | Uint8Array =>
  Array.isArray(value) || value instanceof Uint8Array;

class Members {
  private index = -1;
  private readonly length: number;
  private readonly fields?: Field[];

  constructor(
    private readonly value: Record<string, unknown>,
    private readonly info?: TypeInfo,
  ) {
    if (indexed(value)) {
      this.length = value.length;
      return;
    }
    this.fields = dataFields(info, value);
    this.length = this.fields.length;
  }

  matches(other: Record<string, unknown>) {
    if (!this.fields) return indexed(other) && other.length === this.length;
    return !!this.info?.fields || Object.keys(other).length === this.length;
  }

  advance() {
    return ++this.index < this.length;
  }

  get type() {
    if (this.fields) return this.fields[this.index]!.type;
    return this.info?.args?.[this.info.kind === "tuple" ? this.index : 0];
  }

  has(other: Record<string, unknown>) {
    return !this.fields || Object.hasOwn(other, this.fields[this.index]!.name);
  }

  read(value = this.value) {
    if (!this.fields) return value[this.index];
    return payload(value, this.fields[this.index]!);
  }
}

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
