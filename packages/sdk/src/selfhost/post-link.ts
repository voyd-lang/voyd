import { optimizeBinaryenModule } from "@voyd-lang/lib/binaryen-optimize.js";
import { sameBytes } from "@voyd-lang/lib/bytes.js";
import binaryen from "binaryen";
import { readLinkedModule } from "./link-map.js";
import { relocateRelease } from "./relocate-release.js";

/** Shared by Node and browser SDKs. The compiler and its reproducible
 * bootstrap remain independent of the optional host-side optimizer. */
export function postLink(
  wasm: Uint8Array,
  emitWasmText = false,
  cache?: PostLinkCache,
) {
  // Avoid retaining WAT and never expose cached bytes.
  const last = cache?.last;
  if (!emitWasmText && cache && last) {
    if (sameBytes(wasm, last.input)) {
      // Adopt an equal fresh image too. The next unchanged request can
      // use identity without keeping two copies of the same module.
      last.input = wasm;
      return { wasm: last.bytes.slice(), wasmText: undefined };
    }
    const bytes = relocateRelease(wasm, last);
    if (bytes) {
      // A module also exposes its custom sections. Only an exact hit
      // above can reuse an already compiled WebAssembly.Module.
      cache.last = { input: wasm, bytes };
      return { wasm: bytes.slice(), wasmText: undefined };
    }
  }
  const debug = binaryen.getDebugInfo();
  try {
    binaryen.setDebugInfo(true);
    const { mod, emit } = readLinkedModule(wasm);
    try {
      optimizeBinaryenModule(mod, {
        linked: true,
        preserveFrames: "fn.*",
        // Inlining a checked helper can erase the only instruction with
        // the caller's location. Keep its span on the call. Unchecked
        // loads, projections and other hot helpers remain inlineable.
        keepOutOfLine: [
          "ring.replace",
          // Share the allocation and miss path of the literal pool
          // instead of cloning it into every string expression.
          "sourceLiteral",
          "read.boxedI32",
          "fail",
          "op.*",
          "bytes.at",
          "bytes.push",
          "array.at*",
          "array.set*",
          "text.byteRange",
          "trait.receiver",
        ],
      });
      if (!mod.validate())
        throw new Error("Invalid Wasm after Binaryen optimization");
      const output = emit();
      const wasmText = emitWasmText ? mod.emitText() : undefined;
      if (cache) cache.last = { input: wasm, bytes: Uint8Array.from(output) };
      return { wasm: output, wasmText };
    } finally {
      mod.dispose();
    }
  } finally {
    binaryen.setDebugInfo(debug);
  }
}

/** One generation of private bytes. A new generation must get a fresh
 * slot even if we can apply all its edits in place. */
export type CachedImage = {
  bytes: Uint8Array;
  module?: WeakRef<WebAssembly.Module>;
};

/** Private to one compiler. The input is the guest's unexposed byte buffer. */
export type PostLinkCache = {
  last?: CachedImage & { input: Uint8Array };
};
