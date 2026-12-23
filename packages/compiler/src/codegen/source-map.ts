import binaryen from "binaryen";
import { ABI_SECTION, type Artifact, type Span } from "@voyd-lang/lib/abi.js";

/** Source spans use JS offsets. Binaryen takes a one-based line and a
 * zero-based column, and tracks locations as it rewrites expressions. */
export class SourceLocations {
  private readonly mod: binaryen.Module;
  private readonly sources?: ReadonlyMap<string, string>;
  private readonly files = new Map<
    string,
    { index: number; starts: number[] }
  >();

  constructor(mod: binaryen.Module, sources?: ReadonlyMap<string, string>) {
    this.mod = mod;
    this.sources = sources;
  }

  attach(
    fn: binaryen.FunctionRef,
    spans: Map<binaryen.ExpressionRef, Span>,
  ): void {
    if (!this.sources) return;
    for (const [expr, span] of spans) {
      const file = this.file(span.file);
      if (!file) continue;
      const line = findLine(file.starts, span.start);
      this.mod.setDebugLocation(
        fn,
        expr,
        file.index,
        line + 1,
        span.start - file.starts[line]!,
      );
    }
  }

  emitBinary(artifact: Artifact): Uint8Array {
    const sections = [section(ABI_SECTION, utf8(JSON.stringify(artifact)))];
    if (this.files.size) {
      // Source-map offsets describe the code section. Appending custom
      // sections leaves those offsets unchanged. Never embed source contents.
      const { sourceMap } = this.mod.emitBinary("voyd.map");
      if (!sourceMap) throw new Error("Missing Binaryen source map");
      const url = utf8(
        `data:application/json;charset=utf-8,${encodeURIComponent(sourceMap)}`,
      );
      sections.push(section("sourceMappingURL", lengthPrefixed(url)));
    }
    return concat([this.mod.emitBinary(), ...sections]);
  }

  private file(path: string) {
    const known = this.files.get(path);
    if (known) return known;
    const source = this.sources?.get(path);
    if (source === undefined) return;
    const starts = [0];
    for (let i = 0; i < source.length; i++) {
      if (source.charCodeAt(i) === 10) starts.push(i + 1);
    }
    // Binaryen 125 writes source names directly into a quoted JSON string.
    const index = this.mod.addDebugInfoFileName(
      JSON.stringify(path).slice(1, -1),
    );
    const file = { index, starts };
    this.files.set(path, file);
    return file;
  }
}

function findLine(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! > offset) hi = mid;
    else lo = mid;
  }
  return lo;
}

// Binaryen's JS custom-section API temporarily places the entire payload on
// its fixed-size native stack. Append directly to support large debug data.
function section(name: string, payload: Uint8Array): Uint8Array {
  const label = lengthPrefixed(utf8(name));
  return concat([
    new Uint8Array([0]),
    leb128(label.length + payload.length),
    label,
    payload,
  ]);
}

function lengthPrefixed(data: Uint8Array): Uint8Array {
  return concat([leb128(data.length), data]);
}

function leb128(value: number): Uint8Array {
  const bytes: number[] = [];
  while (value >= 128) {
    bytes.push(0x80 | (value & 0x7f));
    value >>>= 7;
  }
  return Uint8Array.from([...bytes, value]);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
