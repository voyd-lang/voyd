import { encode, Encoder } from "@msgpack/msgpack";
import { checkDepth } from "./convert.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";

export function encodeMessage(value: unknown): Uint8Array {
  try {
    return new Writer().encode(value);
  } catch (error) {
    if (error instanceof VoydDataError) throw error;
    return invalid("$", error instanceof Error ? error.message : String(error));
  }
}

/**
 * Read exactly one MessagePack tree. The ordinary JS object decoder replaces
 * malformed UTF-8 and collapses duplicate keys before validation. Here each
 * key and length is checked at its original path before any child allocation.
 */
export function decodeMessage(bytes: unknown): unknown {
  if (!(bytes instanceof Uint8Array)) mismatch("$", "Bytes", bytes);
  const reader = new Reader(bytes);
  const value = reader.read("$", 0);
  if (reader.offset !== bytes.length) invalid("$", "trailing bytes");
  return value;
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// The ordinary encoder treats both zeroes as integer zero. Its float option
// applies to every number in a message, so select it for this scalar alone.
const negativeZero = encode(-0, { forceIntegerToFloat: true });

/** Frame collections here and let the library choose the standard encoding
 * of each scalar. Copy shared encoder output before the next scalar reuses it. */
class Writer {
  private readonly scalar = new Encoder({
    useBigInt64: true,
    initialBufferSize: 64,
  });
  private bytes = new Uint8Array(256);
  private offset = 0;

  encode(value: unknown) {
    this.write(value, 0);
    return this.bytes.slice(0, this.offset);
  }

  private write(value: unknown, depth: number): void {
    checkDepth(depth, "$");
    if (Array.isArray(value)) {
      this.header("array", value.length);
      for (const item of value) this.write(item, depth + 1);
      return;
    }
    if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
      const fields = value as Record<string, unknown>;
      const keys = Object.keys(fields);
      this.header("map", keys.length);
      for (const key of keys) {
        this.append(this.scalar.encodeSharedRef(key));
        this.write(fields[key], depth + 1);
      }
      return;
    }
    this.append(
      Object.is(value, -0) ? negativeZero : this.scalar.encodeSharedRef(value),
    );
  }

  private header(kind: "array" | "map", count: number) {
    const size = count < 16 ? 1 : count <= 0xffff ? 3 : 5;
    const start = this.reserve(size);
    if (size === 1) {
      this.bytes[start] = (kind === "array" ? 0x90 : 0x80) + count;
      return;
    }
    const view = new DataView(this.bytes.buffer);
    this.bytes[start] = (kind === "array" ? 0xdc : 0xde) + (size === 5 ? 1 : 0);
    if (size === 3) view.setUint16(start + 1, count);
    else view.setUint32(start + 1, count);
  }

  private append(bytes: Uint8Array) {
    const start = this.reserve(bytes.length);
    this.bytes.set(bytes, start);
  }

  private reserve(size: number): number {
    const start = this.offset;
    this.offset += size;
    if (this.offset > this.bytes.length) {
      const next = new Uint8Array(Math.max(this.offset, this.bytes.length * 2));
      next.set(this.bytes);
      this.bytes = next;
    }
    return start;
  }
}

class Reader {
  private readonly view: DataView;
  offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  read(path: string, depth: number): unknown {
    checkDepth(depth, path);
    const head = this.view.getUint8(this.take(1, path));
    if (head < 0x80) return head;
    if (head >= 0xe0) return head - 256;
    if (head < 0x90) return this.map(head & 15, path, depth);
    if (head < 0xa0) return this.array(head & 15, path, depth);
    if (head < 0xc0) return this.text(head & 31, path);
    switch (head) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
      case 0xc5:
      case 0xc6:
        return this.binary(this.length(head - 0xc4, path), path);
      case 0xca:
        return this.view.getFloat32(this.take(4, path));
      case 0xcb:
        return this.view.getFloat64(this.take(8, path));
      case 0xcc:
        return this.view.getUint8(this.take(1, path));
      case 0xcd:
        return this.view.getUint16(this.take(2, path));
      case 0xce:
        return this.view.getUint32(this.take(4, path));
      case 0xcf:
        return this.view.getBigUint64(this.take(8, path));
      case 0xd0:
        return this.view.getInt8(this.take(1, path));
      case 0xd1:
        return this.view.getInt16(this.take(2, path));
      case 0xd2:
        return this.view.getInt32(this.take(4, path));
      case 0xd3:
        return this.view.getBigInt64(this.take(8, path));
      case 0xd9:
      case 0xda:
      case 0xdb:
        return this.text(this.length(head - 0xd9, path), path);
      case 0xdc:
      case 0xdd:
        return this.array(this.length(head - 0xdb, path), path, depth);
      case 0xde:
      case 0xdf:
        return this.map(this.length(head - 0xdd, path), path, depth);
      default:
        return invalid(path, "unsupported tag 0x" + head.toString(16));
    }
  }

  private take(size: number, path: string): number {
    const start = this.offset;
    if (size > this.bytes.length - start) invalid(path, "truncated input");
    this.offset += size;
    return start;
  }

  private length(width: number, path: string) {
    if (width === 0) return this.view.getUint8(this.take(1, path));
    if (width === 1) return this.view.getUint16(this.take(2, path));
    return this.view.getUint32(this.take(4, path));
  }

  private binary(length: number, path: string) {
    const start = this.take(length, path);
    return this.bytes.subarray(start, this.offset);
  }

  private text(length: number, path: string) {
    const data = this.binary(length, path);
    try {
      return utf8.decode(data);
    } catch {
      return invalid(path, "invalid UTF-8");
    }
  }

  private array(length: number, path: string, depth: number) {
    const items: unknown[] = [];
    for (let i = 0; i < length; i++) {
      items.push(this.read(`${path}[${i}]`, depth + 1));
    }
    return items;
  }

  private map(length: number, path: string, depth: number) {
    const value: Record<string, unknown> = Object.create(null);
    for (let i = 0; i < length; i++) {
      const key = this.read(path, depth + 1);
      if (typeof key !== "string") invalid(path, "map key must be a string");
      const at = fieldPath(path, key);
      if (Object.hasOwn(value, key)) {
        throw new VoydDataError({
          category: "DuplicateField",
          path: at,
          expected: "a unique field",
          actual: key,
        });
      }
      value[key] = this.read(at, depth + 1);
    }
    return value;
  }
}

function invalid(path: string, actual: string): never {
  throw new VoydDataError({
    category: "InvalidEncoding",
    path,
    expected: "one MessagePack value",
    actual,
  });
}
