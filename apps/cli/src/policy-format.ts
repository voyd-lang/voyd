import type { ExecutionLimits } from "@voyd-lang/sdk/grants";
import { resolvePolicy } from "@voyd-lang/sdk/js-host";

// The generated readers supply every field, including optional ones. Missing
// and null must stay distinct, especially for an adapter's function list.
type Reader<T> = (input: unknown, field: string) => T;
type Fields<T> = { [K in keyof T]-?: Reader<T[K]> };

export function record<T extends object>(name: string, fields: Fields<T>) {
  return (input: unknown): T => {
    const value = object(input, name);
    return decode(value, fields, name) as T;
  };
}

export function tagged<T extends { kind: string }>(variants: {
  [K in T["kind"]]: Fields<Omit<Extract<T, { kind: K }>, "kind">>;
}) {
  return (input: unknown): T => {
    const { kind, ...value } = object(input, "grant");
    if (typeof kind !== "string" || !Object.hasOwn(variants, kind))
      throw new Error("Unknown grant kind " + String(kind));
    const fields = variants[kind as T["kind"]];
    return { kind, ...decode(value, fields, kind) } as T;
  };
}

export function optional<T>(read: Reader<T>): Reader<T | undefined> {
  return (value, field) =>
    value === undefined ? undefined : read(value, field);
}

export function list<T>(read: Reader<T>): Reader<T[]> {
  return (value, field) => {
    if (!Array.isArray(value)) throw new Error("Expected a list of " + field);
    return value.map((entry) => read(entry, field));
  };
}

export function id(value: unknown, field: string) {
  if (typeof value !== "string" || !value || /[\s\p{C}]/u.test(value))
    throw new Error("Invalid " + field + " ID");
  return value;
}

export function readExecutionLimits(value: unknown): ExecutionLimits {
  return resolvePolicy({ limits: object(value, "limits") }).limits;
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a " + name + " object");
  return value as Record<string, unknown>;
}

function decode(
  value: Record<string, unknown>,
  fields: Record<string, Reader<unknown>>,
  name: string,
) {
  for (const key of Object.keys(value))
    if (!Object.hasOwn(fields, key))
      throw new Error("Unknown " + name + " field " + key);
  const result: Record<string, unknown> = {};
  for (const [key, read] of Object.entries(fields)) {
    const field = read(value[key], key);
    if (field !== undefined) result[key] = field;
  }
  return result;
}
