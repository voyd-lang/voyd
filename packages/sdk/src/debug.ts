import { SourceMap } from "node:module";

/** Show V8 frames from this Voyd module at their original call sites.
 * Preserve unmapped frames and the original error. Do not read any files
 * or follow external sourceMappingURL references. */
export function formatVoydStack(
  error: Error,
  wasm: Uint8Array | WebAssembly.Module,
): string {
  const stack = error.stack ?? String(error);
  if (!stack.includes("wasm://wasm/")) return stack;
  try {
    const map = sourceMap(wasm);
    if (!map) return stack;
    return stack.replace(
      /^([ \t]+at )(?:entry\.)?fn\.\d+\.(.+?) \(wasm:\/\/wasm\/[^:\s]+:(?:wasm-function\[\d+\]:(0x[\da-fA-F]+)|1:(\d+))\)$/gm,
      (
        frame,
        prefix: string,
        name: string,
        offset?: string,
        column?: string,
      ) => {
        // Wasm uses a single generated line, indexed by module byte offset.
        // Stack formatters using CallSite report the same offset as a
        // one-based decimal column instead of V8's hexadecimal address.
        const entry = map.findEntry(
          0,
          offset ? Number(offset) : Number(column) - 1,
        );
        if (!("originalSource" in entry) || !entry.originalSource) return frame;
        const location = [
          entry.originalSource,
          entry.originalLine + 1,
          entry.originalColumn + 1,
        ].join(":");
        return prefix + name + " (" + location + ")";
      },
    );
  } catch {
    // A missing or malformed map must not obscure the original failure.
    return stack;
  }
}

const maps = new WeakMap<WebAssembly.Module, SourceMap>();

function sourceMap(wasm: Uint8Array | WebAssembly.Module) {
  const module =
    wasm instanceof WebAssembly.Module
      ? wasm
      : new WebAssembly.Module(Uint8Array.from(wasm));
  const cached = maps.get(module);
  if (cached) return cached;
  const [section] = WebAssembly.Module.customSections(
    module,
    "sourceMappingURL",
  );
  if (!section) return;
  const data = new Uint8Array(section);
  // The URL is prefixed by its length as a u32 in unsigned LEB128.
  let length = 0;
  for (let i = 0; i < Math.min(5, data.length); i++) {
    const byte = data[i]!;
    length += (byte & 0x7f) * 2 ** (7 * i);
    if (byte & 0x80) continue;
    if (length !== data.length - i - 1) return;
    const url = new TextDecoder().decode(data.subarray(i + 1));
    const prefix = "data:application/json;charset=utf-8,";
    if (!url.startsWith(prefix)) return;
    const map = new SourceMap(
      JSON.parse(decodeURIComponent(url.slice(prefix.length))),
    );
    maps.set(module, map);
    return map;
  }
}
