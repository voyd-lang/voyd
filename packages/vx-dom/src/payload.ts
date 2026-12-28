import { normalizeRenderFrame } from "./normalize.js";
import type { VxRenderFrame } from "./types.js";

/** Markers cannot collide with Voyd field identifiers. Typed messages can
 * contain data that JSON would otherwise erase, coerce or reject. */
export function encodeHydrationData(frame: VxRenderFrame): string {
  return encodeValue(frame);
}

export type VxSeed = { version: number; value: unknown };

export function encodeVxSeed(seed: VxSeed): string {
  return encodeValue(decodeVxSeed(seed));
}

export function decodeVxSeed(input: VxSeed | string): VxSeed {
  const seed =
    typeof input === "string"
      ? (JSON.parse(input, decodeValue) as VxSeed)
      : input;
  if (
    !seed ||
    !Number.isSafeInteger(seed.version) ||
    seed.version < 1 ||
    !Object.hasOwn(seed, "value") ||
    seed.value === undefined
  )
    throw new TypeError("Invalid VX application seed");
  return { version: seed.version, value: seed.value };
}

function encodeValue(frame: VxRenderFrame | VxSeed): string {
  return JSON.stringify(frame, (_name, value: unknown) => {
    if (typeof value === "bigint")
      return value > 0x7fff_ffff_ffff_ffffn
        ? { $u64: value.toString() }
        : { $i64: value.toString() };
    if (value instanceof Uint8Array) return { $bytes: Array.from(value) };
    if (typeof value === "number" && !Number.isFinite(value))
      return { $float: String(value) };
    if (Object.is(value, -0)) return { $float: "-0" };
    return value;
  }).replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function decodeHydrationData(data: string): VxRenderFrame {
  return normalizeRenderFrame(JSON.parse(data, decodeValue));
}

function decodeValue(_name: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).length !== 1) return value;
  if (typeof fields.$i64 === "string" && /^-?\d{1,19}$/.test(fields.$i64)) {
    const integer = BigInt(fields.$i64);
    if (BigInt.asIntN(64, integer) === integer) return integer;
  }
  if (typeof fields.$u64 === "string" && /^\d{1,20}$/.test(fields.$u64)) {
    const integer = BigInt(fields.$u64);
    if (BigInt.asUintN(64, integer) === integer) return integer;
  }
  if (Array.isArray(fields.$bytes) && fields.$bytes.every(validByte)) {
    return Uint8Array.from(fields.$bytes);
  }
  if (
    typeof fields.$float === "string" &&
    ["NaN", "Infinity", "-Infinity", "-0"].includes(fields.$float)
  ) {
    return Number(fields.$float);
  }
  if (
    "$u64" in fields ||
    "$i64" in fields ||
    "$bytes" in fields ||
    "$float" in fields
  ) {
    throw new TypeError("vx-dom invalid typed value in hydration message");
  }
  return value;
}

const validByte = (byte: unknown): byte is number =>
  typeof byte === "number" &&
  Number.isInteger(byte) &&
  byte >= 0 &&
  byte <= 255;
