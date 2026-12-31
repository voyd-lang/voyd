import { decode, encode } from "@jridgewell/sourcemap-codec";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { sameBytes } from "@voyd-lang/lib/bytes.js";
import {
  concat,
  inlineSourceMap,
  sourceMapSection,
  wasmSections,
} from "@voyd-lang/lib/wasm-sections.js";
import { locations, type Mark } from "./link-map.js";

/** Comments and whitespace can change spans without changing instructions.
 * Reuse the optimized image only if Binaryen would read the same module,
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
    !sameBytes(next.core, old.core) ||
    !sameBytes(next.names, old.names)
  )
    return;

  // emitWithSections appends the unmodified ABI and the optimized map.
  const output = wasmSections(previous.bytes);
  const abi = output.at(-2);
  const map = output.at(-1);
  if (abi?.name !== ABI_SECTION || map?.name !== "sourceMappingURL") return;
  const relocated = sameBytes(old.map.bytes, next.map.bytes)
    ? map.bytes
    : moveLocations(
        locations(old.map.payload, previous.input),
        locations(next.map.payload, input),
        map.payload,
      );
  if (!relocated) return;
  return concat([
    previous.bytes.subarray(
      0,
      abi.bytes.byteOffset - previous.bytes.byteOffset,
    ),
    next.abi,
    relocated,
  ]);
}

// Require the linker's exact section order. In particular, all the code
// precedes the custom sections, so resizing the ABI cannot shift any PC.
function split(wasm: Uint8Array) {
  const sections = wasmSections(wasm);
  const abi = sections.at(-3);
  const names = sections.at(-2);
  const map = sections.at(-1);
  if (
    abi?.name !== ABI_SECTION ||
    names?.name !== "name" ||
    map?.name !== "sourceMappingURL" ||
    sections.slice(0, -3).some((s) => s.id === 0)
  )
    return;
  return {
    core: wasm.subarray(0, abi.bytes.byteOffset - wasm.byteOffset),
    names: names.bytes,
    abi: abi.bytes,
    map,
  };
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
