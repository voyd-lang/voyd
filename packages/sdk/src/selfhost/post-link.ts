import { optimizeBinaryenModule } from "@voyd-lang/lib/binaryen-optimize.js";
import binaryen from "binaryen";
import { readLinkedModule } from "./link-map.js";

/** Shared by Node and browser SDKs. The compiler and its reproducible
 * bootstrap remain independent of the optional host-side optimizer. */
export function postLink(
  wasm: Uint8Array,
  emitWasmText = false,
  cache?: PostLinkCache,
) {
  // Compare the entire freshly linked module, including the ABI and
  // debug sections. Avoid retaining WAT and never expose cached bytes.
  const last = cache?.last;
  if (!emitWasmText && last && identical(wasm, last.input)) {
    return { wasm: last.output.slice(), wasmText: undefined };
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
      if (cache) cache.last = { input: wasm, output: Uint8Array.from(output) };
      return { wasm: output, wasmText };
    } finally {
      mod.dispose();
    }
  } finally {
    binaryen.setDebugInfo(debug);
  }
}

/** Private to one compiler. The input is the guest's unexposed byte buffer. */
export type PostLinkCache = {
  last?: { input: Uint8Array; output: Uint8Array };
};

function identical(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
