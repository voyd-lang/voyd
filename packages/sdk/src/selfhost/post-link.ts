import { optimizeBinaryenModule } from "@voyd-lang/lib/binaryen-optimize.js";
import binaryen from "binaryen";
import { readLinkedModule } from "./link-map.js";

/** Shared by Node and browser SDKs. The compiler and its reproducible
 * bootstrap remain independent of the optional host-side optimizer. */
export function postLink(wasm: Uint8Array, emitWasmText = false) {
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
      return {
        wasm: emit(),
        wasmText: emitWasmText ? mod.emitText() : undefined,
      };
    } finally {
      mod.dispose();
    }
  } finally {
    binaryen.setDebugInfo(debug);
  }
}
