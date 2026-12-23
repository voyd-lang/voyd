import { decode, encode } from "@msgpack/msgpack";
import { asObject, checkDepth } from "./convert.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";

export const encodeMessage = (value: unknown): Uint8Array =>
  transport(() => encode(value, { useBigInt64: true, maxDepth: 128 }));

/**
 * Decode exactly one value. MessagePack permits repeating map keys. Use a
 * separate slot per occurrence so duplicate names survive the library's map
 * materialization and can be reported with their original nested path.
 */
export function decodeMessage(bytes: unknown): unknown {
  if (!(bytes instanceof Uint8Array)) mismatch("$", "Bytes", bytes);
  const keys: string[] = [];
  const raw = transport(() =>
    decode(bytes, {
      useBigInt64: true,
      // Each member consumes at least one byte. Reject impossible lengths before
      // allocating storage for an untrusted collection header.
      maxArrayLength: bytes.length,
      maxMapLength: Math.floor(bytes.length / 2),
      maxStrLength: bytes.length,
      maxBinLength: bytes.length,
      maxExtLength: 0,
      mapKeyConverter(key) {
        if (typeof key !== "string")
          throw new TypeError("map keys must be strings");
        return keys.push(key) - 1;
      },
    }),
  );

  function restore(value: unknown, path: string, depth: number): unknown {
    checkDepth(depth, path);
    if (
      value === null ||
      typeof value !== "object" ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) =>
        restore(item, `${path}[${index}]`, depth + 1),
      );
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const [index, field] of Object.entries(asObject(value, path))) {
      const name = keys[Number(index)];
      const at = fieldPath(path, name);
      if (Object.hasOwn(result, name))
        throw new VoydDataError({
          category: "DuplicateField",
          path: at,
          expected: "a unique field",
          actual: name,
        });
      result[name] = restore(field, at, depth + 1);
    }
    return result;
  }
  return restore(raw, "$", 0);
}

function transport<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    throw new VoydDataError({
      category: "InvalidEncoding",
      path: "$",
      expected: "one MessagePack value",
      actual: error instanceof Error ? error.message : String(error),
    });
  }
}
