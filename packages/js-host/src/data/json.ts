import { mismatch } from "./errors.js";
import type { Scalar } from "./plan.js";

/** Serialize an already validated host DTO using the std::json wire policy. */
export function encodeJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, item) => jsonOutput(item, "$"));
}

function jsonOutput(value: unknown, path: string): unknown {
  // Missing optional fields have already been omitted from the record.
  // A present unit payload must survive inside Result<void, E>.
  if (value === undefined) return null;
  if (typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) {
    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += 16_384) {
      chunks.push(String.fromCharCode(...value.subarray(i, i + 16_384)));
    }
    return btoa(chunks.join(""));
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    mismatch(path, "a finite JSON number", value);
  }
  return value;
}

/** Convert JSON-only encodings before the ordinary DTO checks run. */
export function jsonInput(type: Scalar, value: unknown, path: string): unknown {
  if (type === "u64" && typeof value === "string") {
    if (!/^\d{1,20}$/.test(value))
      mismatch(path, "an unsigned decimal integer", value);
    return BigInt(value);
  }
  if (type === "i64" && typeof value === "string") {
    if (!/^-?\d{1,19}$/.test(value))
      mismatch(path, "a signed decimal integer", value);
    return BigInt(value);
  }
  if (type === "Bytes" && typeof value === "string") {
    let bytes: string;
    try {
      bytes = atob(value);
    } catch {
      return mismatch(path, "base64", value);
    }
    if (btoa(bytes) !== value) mismatch(path, "canonical base64", value);
    return Uint8Array.from(bytes, (c) => c.charCodeAt(0));
  }
  if ((type === "f32" || type === "f64") && typeof value === "bigint") {
    if (!Number.isSafeInteger(Number(value)))
      mismatch(path, "a safe integer", value);
    return Number(value);
  }
  if (
    typeof value === "number" &&
    !Number.isFinite(type === "f32" ? Math.fround(value) : value)
  ) {
    mismatch(path, "a finite JSON number", value);
  }
  return value;
}
