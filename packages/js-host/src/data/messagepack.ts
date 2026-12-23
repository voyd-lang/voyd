import { encode } from "@msgpack/msgpack";
import { checkDepth } from "./convert.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";

export function encodeMessage(value: unknown): Uint8Array {
  try {
    // The encoder counts the root as level one.
    return encode(value, { useBigInt64: true, maxDepth: 129 });
  } catch (error) {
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
