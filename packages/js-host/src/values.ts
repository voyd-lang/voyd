/** DTOs crossing the adapter boundary carry their nominal type separately
 * from their fields. User keys such as "__proto__" are ordinary data. */
const types = new WeakMap<object, string>();

export function brand<T extends object>(value: T, type: string): T {
  types.set(value, type);
  return value;
}

export function record<T extends Record<string, unknown>>(
  type: string,
  fields: T,
): T & Record<string, unknown> {
  return brand(Object.assign(Object.create(null), fields), type);
}

export function variant(name: string, fields: Record<string, unknown> = {}) {
  return record(name, fields);
}

export function tuple(type: string, items: unknown[]) {
  return brand(items, type);
}

/** Use the declared signature for primitives. In particular a JavaScript
 * number alone cannot distinguish i32, f32 and f64. */
export function typeOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  return types.get(value) ?? (Array.isArray(value) ? "Array" : "");
}
