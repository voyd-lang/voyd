import binaryen from "binaryen";
import {
  customSection,
  debugFile,
  emitWithSections,
  utf8,
} from "@voyd-lang/lib/wasm-sections.js";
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
    const abi = customSection(ABI_SECTION, utf8(JSON.stringify(artifact)));
    return emitWithSections(this.mod, [abi], this.files.size > 0);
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
    const index = debugFile(this.mod, path);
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
