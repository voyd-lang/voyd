import { decode, encode } from "@jridgewell/sourcemap-codec";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { sameBytes } from "@voyd-lang/lib/bytes.js";
import {
  concat,
  inlineSourceMap,
  sourceMapSection,
  u32,
  WasmReader,
  wasmSections,
  type WasmSection,
} from "@voyd-lang/lib/wasm-sections.js";
import { locations, type Mark } from "./link-map.js";

/** Reuse optimized code only if Binaryen would read the same instructions,
 * tag the same calls and see the same relationships between locations. */
export function relocateRelease(
  input: Uint8Array,
  previous: { input: Uint8Array; bytes: Uint8Array },
): Uint8Array | undefined {
  const next = split(input);
  const old = split(previous.input);
  if (
    !next ||
    !old ||
    !!next.data !== !!old.data ||
    !!next.map !== !!old.map ||
    !sameBytes(next.core, old.core) ||
    !sameBytes(next.names, old.names)
  )
    return;

  // emitWithSections appends the unmodified ABI and the optimized map.
  const output = wasmSections(previous.bytes);
  const map = takeMap(output);
  const abi = output.pop();
  if (abi?.name !== ABI_SECTION) return;
  if (old.data && next.data && !sameBytes(old.data.bytes, next.data.bytes)) {
    // The linked passes inline functions and simplify locals and control
    // flow. None evaluate passive segment contents. Require the original
    // data to have passed through verbatim, at the end of the code.
    const data = output.at(-2);
    const names = output.at(-1);
    const count = passiveCount(old.data);
    if (
      data?.id !== 11 ||
      names?.name !== "name" ||
      !sameBytes(data.bytes, old.data.bytes) ||
      !count ||
      count !== passiveCount(next.data)
    )
      return;
    data.bytes = next.data.bytes;
  }
  const parts = [
    previous.bytes.subarray(0, 8),
    ...output.map((s) => s.bytes),
    next.abi,
  ];
  if (!map) {
    // The linker can supply a map without any calls or leaf results for
    // Binaryen to mark. Only keep it absent if that is still true.
    if (next.map && locations(next.map.payload, input).length) return;
    return concat(parts);
  }
  if (!old.map || !next.map) return;
  const relocated = sameBytes(old.map.bytes, next.map.bytes)
    ? map.bytes
    : moveLocations(
        locations(old.map.payload, previous.input),
        locations(next.map.payload, input),
        map.payload,
      );
  if (!relocated) return;
  return concat([...parts, relocated]);
}

function takeMap(sections: WasmSection[]) {
  if (sections.at(-1)?.name === "sourceMappingURL") return sections.pop();
}

// The linker emits data and custom sections after code. Resizing either
// cannot shift any instruction or source map offset.
function split(wasm: Uint8Array) {
  const sections = wasmSections(wasm);
  const map = takeMap(sections);
  const names = sections.pop();
  const abi = sections.pop();
  if (
    abi?.name !== ABI_SECTION ||
    names?.name !== "name" ||
    sections.some((s) => s.id === 0)
  )
    return;
  const last = sections.at(-1);
  const data = last?.id === 11 ? last : undefined;
  return {
    core: wasm.subarray(0, (data ?? abi).bytes.byteOffset - wasm.byteOffset),
    data,
    names: names.bytes,
    abi: abi.bytes,
    map,
  };
}

function passiveCount(data: WasmSection) {
  const reader = new WasmReader(data.payload);
  const count = reader.u32();
  // Binaryen re-encodes every integer at its shortest width, including
  // the section size. Do not copy padding from an unfamiliar producer.
  let length = 1 + u32(data.payload.length).length + u32(count).length;
  for (let i = 0; i < count; i++) {
    if (reader.u32() !== 1) return;
    const size = reader.u32();
    if (!size || size > data.payload.length - reader.offset) return;
    length += 1 + u32(size).length + size;
    reader.offset += size;
  }
  if (reader.offset === data.payload.length && length === data.bytes.length)
    return count;
}

function moveLocations(before: Mark[], after: Mark[], payload: Uint8Array) {
  if (before.length !== after.length) return;
  const files = new Map<string, Map<string, { from: Mark; to: Mark }>>();
  for (let i = 0; i < before.length; i++) {
    const from = before[i]!;
    const to = after[i]!;
    if (from.offset !== to.offset || from.file !== to.file) return;
    let points = files.get(from.file);
    if (!points) files.set(from.file, (points = new Map()));
    const key = position(from.line, from.column);
    const known = points.get(key);
    if (known && compare(known.to, to) !== 0) return;
    points.set(key, { from, to });
  }
  // The optimizer can coalesce locations or propagate a call's mark to
  // multiple instructions. Reject splits, merges and changes of order.
  for (const points of files.values()) {
    const sorted = [...points.values()].sort((a, b) => compare(a.from, b.from));
    for (let i = 1; i < sorted.length; i++)
      if (compare(sorted[i - 1]!.to, sorted[i]!.to) >= 0) return;
  }

  const raw = inlineSourceMap(payload);
  const map = JSON.parse(raw) as { sources: string[]; mappings: string };
  const segments = decode(map.mappings);
  // Only rewrite a map we can serialize identically, including escaping
  // of source names. Unmapped ranges keep their original offsets.
  if (
    JSON.stringify(map) !== raw ||
    segments.length !== 1 ||
    encode(segments) !== map.mappings
  )
    return;
  for (const entry of segments[0]!) {
    if (entry.length === 1) continue;
    if (entry.length !== 4) return;
    const moved = files
      .get(map.sources[entry[1]]!)
      ?.get(position(entry[2], entry[3]));
    if (!moved) return;
    entry[2] = moved.to.line;
    entry[3] = moved.to.column;
  }
  map.mappings = encode(segments);
  return sourceMapSection(JSON.stringify(map));
}

const position = (line: number, column: number) => line + ":" + column;
const compare = (a: Mark, b: Mark) => a.line - b.line || a.column - b.column;
