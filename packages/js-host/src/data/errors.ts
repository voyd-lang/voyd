export type DataErrorCategory =
  | "MissingField"
  | "UnknownField"
  | "TypeMismatch"
  | "DuplicateField"
  | "InvalidVariant"
  | "InvalidShapeReference"
  | "CustomDtoFailure"
  | "InvalidEncoding"
  | "LimitExceeded";

type Failure = {
  category: DataErrorCategory;
  path: string;
  expected: string;
  actual: string;
  custom?: { code: string; message: string };
};

/** A recoverable data conversion error. A panic in a custom codec still propagates. */
export class VoydDataError extends TypeError {
  readonly category: DataErrorCategory;
  readonly path: string;
  readonly expected: string;
  readonly actual: string;
  readonly custom?: Failure["custom"];

  constructor(failure: Failure) {
    const { category, path, expected, actual, custom } = failure;
    const detail = custom?.message ?? `expected ${expected}, got ${actual}`;
    super(`${category} at ${path}: ${detail}`);
    this.name = "VoydDataError";
    this.path = path;
    this.category = category;
    this.expected = expected;
    this.actual = actual;
    this.custom = custom;
  }
}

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
