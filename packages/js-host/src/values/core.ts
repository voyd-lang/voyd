import type { Context, Place, Primitives, Site } from "../contract.js";

const brands = new WeakMap<object, string>();

export function brand<T extends object>(value: T, type: string): T {
  brands.set(value, type);
  return value;
}

const tuples = new WeakSet<object>();

export function tuple(type: string, items: unknown[]): unknown[] {
  tuples.add(items);
  return brand(items, type);
}

const tag = Symbol("Voyd type");
export type ValueRecord = Record<string, unknown> & { [tag]: string };
export type TraitObject = {
  witness: string;
  value: unknown;
  projections?: Record<string, string>;
};

export function isTraitObject(value: unknown): value is TraitObject {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as ValueRecord)[tag] === "$trait"
  );
}

/** Fields of an intersection refer to the concrete receiver. In particular,
 * user fields named value or witness must never expose the wrapper itself. */
function concrete(value: unknown): unknown {
  while (isTraitObject(value)) value = value.value;
  return value;
}

/** Replacing an exact projected payload keeps the original choice of
 * implementation, including indirect witnesses inside a tuple. */
function replacePayload(original: unknown, value: unknown): unknown {
  if (isTraitObject(original))
    return record("$trait", {
      ...original,
      value: replacePayload(original.value, value),
    });
  if (Array.isArray(original) && tuples.has(original) && Array.isArray(value))
    return tuple(
      typeOf(original),
      original.map((item, i) => replacePayload(item, value[i])),
    );
  return value;
}

function field(ctx: Context, value: unknown, name: string): unknown {
  while (isTraitObject(value)) {
    const target = value.projections?.["read:" + name];
    if (target) return ctx.invokeSync({ target, captures: [] }, [value.value]);
    value = value.value;
  }
  return (value as Record<string, unknown>)[name];
}

export function payload(place: Place<TraitObject>): Place {
  return {
    get: () => place.get().value,
    set: (value) => place.set(record("$trait", { ...place.get(), value })),
  };
}

/** Fields are untrusted identifiers. Keep them separate from JS prototypes and type tags. */
export function record<T extends Record<string, unknown>>(
  type: string,
  fields: T,
): ValueRecord & T {
  const value = Object.assign(Object.create(null), fields);
  Object.defineProperty(value, tag, { value: type });
  return value;
}

export function typeOf(value: unknown): string {
  if (value === null || value === undefined) return "void";
  if (typeof value === "string") return "String";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "bigint") return "i64";
  if (typeof value === "number") return "i32";
  const brand = brands.get(value as object);
  if (brand) return brand;
  if (value instanceof Uint8Array) return "Bytes";
  if (Array.isArray(value)) return "Array";
  return (value as ValueRecord)[tag] ?? "";
}

export function variant(
  name: string,
  fields: Record<string, unknown> = {},
): ValueRecord {
  return record(name, fields);
}

/** Specialize erased library outcomes at the producing instruction, while
 * its narrower result type is still known. A later union can contain both
 * Some<i32> and Some<String>, which must remain distinguishable. */
export function specialize(ctx: Context, site: Site, value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const name = (value as ValueRecord)[tag];
  if (name !== "Some" && name !== "Ok" && name !== "Err") return value;
  const prefix = name + "<";
  const variants = ctx.artifact.types[site.type]?.variants;
  let id: string | undefined;
  if (variants) {
    for (const member of variants) {
      if (!member.startsWith(prefix)) continue;
      if (id) return value;
      id = member;
    }
  } else if (site.type.startsWith(prefix)) {
    id = site.type;
  }
  return id ? record(id, value as ValueRecord) : value;
}

export const none = variant("None");
export const some = (value: unknown): ValueRecord => variant("Some", { value });

export function cell<T>(value: T): Place<T> {
  return {
    get: () => value,
    set(next) {
      value = next;
    },
  };
}

function lens(ctx: Context, place: Place, name: string): Place {
  return {
    get: () => field(ctx, place.get(), name),
    set(value) {
      // Re-read the parent after evaluating the RHS to keep sibling writes.
      let target = place;
      let parent = target.get();
      while (isTraitObject(parent)) {
        target = payload(target as Place<TraitObject>);
        const update = parent.projections?.["write:" + name];
        if (update) {
          ctx.invokeSync({ target: update, captures: [] }, [target, value]);
          return;
        }
        parent = parent.value;
      }
      if (Array.isArray(parent)) {
        const items = parent.slice();
        items[Number(name)] = value;
        target.set(tuple(typeOf(parent), items));
        return;
      }
      target.set(
        record(typeOf(parent), { ...(parent as ValueRecord), [name]: value }),
      );
    },
  };
}

/** Mark a snapshot. Only a later mutation has to allocate new backing storage. */
const shared = new WeakSet<object>();
export function copy<T>(value: T): T {
  if (typeof value !== "object" || value === null || shared.has(value))
    return value;
  shared.add(value);
  if (tag in value || tuples.has(value)) markFields(value);
  return value;
}

// Only record and tuple fields can be lent through a lens. Ordinary array
// and dictionary reads snapshot their elements when extracting them.
function markFields(root: object) {
  const pending = [root];
  while (pending.length) {
    for (const item of Object.values(pending.pop()!)) {
      if (typeof item !== "object" || item === null || shared.has(item))
        continue;
      shared.add(item);
      if (tag in item || tuples.has(item)) pending.push(item);
    }
  }
}

export const isShared = (value: object): boolean => shared.has(value);

function matches(value: unknown, expected: string): boolean {
  const actual = typeOf(value);
  if (actual === expected) return true;
  // Standard variants can be constructed by the host with erased payload types.
  return (
    ["Some", "Ok", "Err"].includes(actual) && expected.startsWith(actual + "<")
  );
}

export const corePrimitives: Primitives = {
  cell: (_ctx, _site, [value]) => cell(value),
  read: (_ctx, _site, [place]) => place.get(),
  write: (_ctx, _site, [place, value]) => place.set(value),
  lens: (ctx, site, [place]) => lens(ctx, place, site.name!),
  copy: (_ctx, _site, [value]) => copy(value),
  record: (ctx, site, args) => {
    const fields = Object.create(null);
    site.names?.forEach((name, i) => {
      if (name) {
        fields[name] = args[i];
        return;
      }
      // A width projection can still carry additional private fields in its
      // physical representation. Only the declared shape participates in a spread.
      const type = site.inputs[i];
      const shape = ctx.artifact.types[type]?.fields;
      if (!shape) throw new TypeError(`Missing spread shape for ${type}`);
      for (const field of shape) fields[field.name] = args[i][field.name];
    });
    return record(site.type, fields);
  },
  field: (ctx, site, [value]) => field(ctx, value, site.name!),
  trait_payload: (_ctx, _site, [value]) => concrete(value),
  trait_rebind: (_ctx, _site, [original, value]) =>
    replacePayload(original, value),
  is: (_ctx, site, [value]) => matches(value, site.name!),
  tuple: (_ctx, site, args) => tuple(site.type, args),
  array: (_ctx, site, args) => brand(args, site.type),
  range: (_ctx, site, [start, end]) =>
    record(site.type, {
      start,
      end,
      inclusive: site.name === "inclusive",
    }),
  concat: (_ctx, _site, [left, right]) => left + right,
};
