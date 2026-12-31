import type binaryen from "binaryen";

/** Append large custom sections outside Binaryen's fixed-size native stack.
 * Source-map offsets depend on the code section, which must stay in place. */
export function emitWithSections(
  mod: binaryen.Module,
  custom: Uint8Array[],
  mapped: boolean,
) {
  if (!mapped) return concat([mod.emitBinary(), ...custom]);
  // Asking for the map also serializes the module. Replace Binaryen's
  // trailing URL instead of serializing the same code a second time.
  const { binary, sourceMap } = mod.emitBinary("voyd.map");
  const last = wasmSections(binary).at(-1);
  if (!sourceMap || last?.name !== "sourceMappingURL")
    throw new Error("Missing trailing Binaryen source map");
  return concat([
    binary.subarray(0, binary.length - last.bytes.length),
    ...custom,
    sourceMapSection(sourceMap),
  ]);
}

export function sourceMapSection(sourceMap: string) {
  return customSection(
    "sourceMappingURL",
    blob(utf8(prefix + encodeURIComponent(sourceMap))),
  );
}

// Binaryen 125 writes source names directly into a quoted JSON string.
export function debugFile(mod: binaryen.Module, file: string) {
  return mod.addDebugInfoFileName(JSON.stringify(file).slice(1, -1));
}

/** Only embedded maps are trusted. Never follow a URL from a module. */
export function inlineSourceMap(payload: Uint8Array): string {
  const input = new WasmReader(payload);
  const url = input.string();
  if (input.offset !== payload.length || !url.startsWith(prefix))
    throw new Error("Expected an inline Voyd source map");
  return decodeURIComponent(url.slice(prefix.length));
}

const prefix = "data:application/json;charset=utf-8,";
const decoder = new TextDecoder();
const encoder = new TextEncoder();
export const utf8 = (text: string) => encoder.encode(text);

export class WasmReader {
  constructor(
    readonly bytes: Uint8Array,
    public offset = 0,
  ) {}
  u32() {
    let result = 0;
    for (
      let shift = 0;
      shift <= 28 && this.offset < this.bytes.length;
      shift += 7
    ) {
      const byte = this.bytes[this.offset++]!;
      if (shift === 28 && byte > 15) break;
      // The fifth byte was range-checked above. Keep all 32 bits,
      // including the sign bit of the intermediate JS bitwise result.
      result |= (byte & 127) << shift;
      if (byte < 128) return result >>> 0;
    }
    throw new Error("Invalid Wasm u32");
  }
  string() {
    const length = this.u32();
    const start = this.offset;
    this.offset += length;
    if (this.offset > this.bytes.length)
      throw new Error("Invalid Wasm string length");
    return decoder.decode(this.bytes.subarray(start, this.offset));
  }
}

export type WasmSection = {
  id: number;
  name?: string;
  bytes: Uint8Array;
  payload: Uint8Array;
};

export function wasmSections(wasm: Uint8Array) {
  const input = new WasmReader(wasm, 8);
  const sections: WasmSection[] = [];
  while (input.offset < wasm.length) {
    const start = input.offset;
    const id = input.u32();
    const size = input.u32();
    const end = input.offset + size;
    const name = id === 0 ? input.string() : undefined;
    if (end > wasm.length || end < input.offset)
      throw new Error("Invalid Wasm section length");
    sections.push({
      id,
      name,
      bytes: wasm.subarray(start, end),
      payload: wasm.subarray(input.offset, end),
    });
    input.offset = end;
  }
  return sections;
}

export function u32(value: number) {
  const data = [];
  while (value >= 128) {
    data.push((value & 127) | 128);
    value >>>= 7;
  }
  return Uint8Array.from([...data, value]);
}

export function blob(bytes: Uint8Array) {
  return concat([u32(bytes.length), bytes]);
}

export function customSection(name: string, data: Uint8Array) {
  return section(0, [blob(utf8(name)), data]);
}

export function section(id: number, parts: Uint8Array[]) {
  const length = parts.reduce((n, p) => n + p.length, 0);
  return concat([Uint8Array.of(id), u32(length), ...parts]);
}

export function concat(parts: Uint8Array[]) {
  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.length;
  }
  return data;
}
