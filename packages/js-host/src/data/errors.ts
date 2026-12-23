import { VoydDataError } from "@voyd-lang/lib/data-plan.js";

export {
  VoydDataError,
  type DataErrorCategory,
} from "@voyd-lang/lib/data-plan.js";

export const fieldPath = (path: string, key: string): string =>
  /^[\p{L}_][\p{L}\p{N}_]*$/u.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;

export function mismatch(
  path: string,
  expected: string,
  value: unknown,
): never {
  const actual =
    value === null
      ? "null"
      : Array.isArray(value)
        ? "array"
        : value instanceof Uint8Array
          ? "Bytes"
          : typeof value === "number" || typeof value === "bigint"
            ? String(value)
            : typeof value;
  throw new VoydDataError({ category: "TypeMismatch", path, expected, actual });
}
