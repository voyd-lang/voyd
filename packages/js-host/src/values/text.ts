import type { Context, Primitive, Primitives, Site } from "../contract.js";
import { arrayPrimitives } from "./array.js";
import { brand, none, some, variant } from "./core.js";
import { interpolate } from "./format.js";

export const textPrimitives: Primitives = {
  text: interpolate,
  string_as_slice: (_ctx, _site, [text]) => asSlice(bytesOf(text)),
  string_byte_len: (_ctx, _site, [text]) => bytesOf(text).byteLength,
  string_rune_len: (_ctx, _site, [text]) => {
    let count = 0;
    for (const byte of bytesOf(text)) if (!continuation(byte)) count++;
    return count;
  },
  string_byte_at: (_ctx, _site, [text, index]) => {
    const byte = bytesOf(text)[index];
    return byte === undefined ? none : some(byte);
  },
  string_slice: (ctx, site, [text, start, count]) => {
    const bytes = bytesOf(text);
    const offset = scalarOffset(bytes, start, 0);
    const end = scalarOffset(bytes, count, offset);
    if (offset < 0 || end < 0)
      return ctx.panic(site.span, "String slice out of bounds");
    return asSlice(bytes.subarray(offset, end));
  },
  string_slice_bytes: (ctx, site, [text, start, count]) => {
    const bytes = bytesOf(text);
    checkSlice(ctx, site, { start, count, length: bytes.length });
    if (continuation(bytes[start]) || continuation(bytes[start + count])) {
      return ctx.panic(site.span, "String byte slice splits a UTF-8 character");
    }
    return asSlice(bytes.subarray(start, start + count));
  },
  string_to_string: (_ctx, _site, [text]) => String(text),
  string_to_bytes: (_ctx, _site, [text]) => bytesOf(text),
  string_from_utf8: fromUtf8,
  string_parse_f64: (_ctx, _site, [text]) => {
    // The Voyd parser validates the lexical grammar before asking the
    // engine for correctly rounded decimal-to-binary conversion.
    const number = Number(String(text));
    return Number.isFinite(number) ? some(number) : none;
  },
  byte_buffer_new: (_ctx, site) => brand([], site.type),
  byte_buffer_push: (ctx, site, args) => {
    const byte = args[1];
    if (byte < 0 || byte > 255)
      return ctx.panic(site.span, "Byte is out of range");
    return arrayPrimitives.array_push(ctx, site, args);
  },
  byte_buffer_as_bytes: (_ctx, _site, [buffer]) => Uint8Array.from(buffer),
  byte_buffer_len: arrayPrimitives.array_len,
  bytes_len: (_ctx, _site, [bytes]) => bytes.byteLength,
  bytes_at: (ctx, site, [bytes, index]) => {
    if (index < 0 || index >= bytes.length)
      return ctx.panic(site.span, "Bytes index out of bounds");
    return bytes[index];
  },
  bytes_slice: (ctx, site, [bytes, start, count]) => {
    checkSlice(ctx, site, { start, count, length: bytes.length });
    return bytes.subarray(start, start + count);
  },
};

const utf8 = new TextEncoder();
// Preserve the leading U+FEFF when decoding a slice of an existing String.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A view retains the original buffer. Slicing again only changes offsets. */
class StringSlice extends Uint8Array {
  override toString(): string {
    return decoder.decode(this);
  }
}

const asSlice = (bytes: Uint8Array<ArrayBuffer>) =>
  brand(
    new StringSlice(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    "StringSlice",
  );

const bytesOf = (text: string | StringSlice): Uint8Array<ArrayBuffer> =>
  typeof text === "string"
    ? utf8.encode(text)
    : new Uint8Array(text.buffer, text.byteOffset, text.byteLength);

const continuation = (byte: number) => (byte & 0xc0) === 0x80;

function scalarOffset(
  bytes: Uint8Array,
  count: number,
  offset: number,
): number {
  if (offset < 0 || count < 0) return -1;
  let index = offset;
  for (let i = 0; i < count; i++) {
    if (index === bytes.length) return -1;
    index++;
    while (continuation(bytes[index])) index++;
  }
  return index;
}

function fromUtf8(
  _ctx: Context,
  _site: Site,
  [bytes]: Parameters<Primitive>[2],
) {
  try {
    return variant("Ok", { value: decoder.decode(bytes) });
  } catch {
    return variant("Err", {
      error: variant("Utf8Error", { message: "Invalid UTF-8" }),
    });
  }
}

function checkSlice(
  ctx: Context,
  site: Site,
  {
    start,
    count,
    length,
  }: {
    start: number;
    count: number;
    length: number;
  },
) {
  if (start < 0 || count < 0 || start + count > length) {
    ctx.panic(site.span, "Slice out of bounds");
  }
}
