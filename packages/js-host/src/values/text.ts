import type { Context, Primitive, Primitives, Site } from "../contract.js";
import { arrayPrimitives } from "./array.js";
import { brand, none, some, variant } from "./core.js";

export const textPrimitives: Primitives = {
  string_as_slice: (_ctx, _site, [text]) => text,
  string_byte_len: (_ctx, _site, [text]) => utf8.encode(text).byteLength,
  string_rune_len: (_ctx, _site, [text]) => Array.from(text).length,
  string_byte_at: (_ctx, _site, [text, index]) => {
    const byte = utf8.encode(text)[index];
    return byte === undefined ? none : some(byte);
  },
  string_slice: (ctx, site, [text, start, count]) => {
    const runes = Array.from(text);
    checkSlice(ctx, site, { start, count, length: runes.length });
    return runes.slice(start, start + count).join("");
  },
  string_slice_bytes: (ctx, site, [text, start, count]) => {
    const bytes = utf8.encode(text);
    checkSlice(ctx, site, { start, count, length: bytes.length });
    if (
      (bytes[start] & 0xc0) === 0x80 ||
      (bytes[start + count] & 0xc0) === 0x80
    ) {
      return ctx.panic(site.span, "String byte slice splits a UTF-8 character");
    }
    return decoder.decode(bytes.subarray(start, start + count));
  },
  string_to_string: (_ctx, _site, [text]) => String(text),
  string_to_bytes: (_ctx, _site, [text]) => utf8.encode(text),
  string_from_utf8: fromUtf8,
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
