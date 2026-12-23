import binaryen from "binaryen";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import { optimizeBinaryenModule } from "@voyd-lang/lib/binaryen-optimize.js";
import type {
  Artifact,
  ProgramCodegenView,
} from "../semantics/codegen-view/index.js";
import { emitFunction } from "./function.js";
import { promoteCells } from "./promote-cells.js";
import { Runtime } from "./runtime.js";
import { SourceLocations } from "./source-map.js";

export type EmitOptions = {
  optimize?: boolean;
  instrument?: boolean;
  emitWasmText?: boolean;
  sources?: ReadonlyMap<string, string>;
};

export function emit(
  view: ProgramCodegenView,
  options: EmitOptions = {},
): { wasm: Uint8Array; wasmText?: string; artifact: Artifact } {
  const mod = new binaryen.Module();
  const debugInfo = binaryen.getDebugInfo();
  try {
    binaryen.setDebugInfo(!!options.sources);
    mod.setFeatures(VOYD_BINARYEN_FEATURES);
    const runtime = new Runtime(mod, view, !!options.instrument);
    const locations = new SourceLocations(mod, options.sources);
    for (const fn of view.functions)
      emitFunction(runtime, promoteCells(fn), locations);
    validate(mod);
    if (options.optimize) {
      optimizeBinaryenModule(mod);
      validate(mod);
    }
    const { artifact } = runtime;
    const wasmText = options.emitWasmText ? mod.emitText() : undefined;
    return { wasm: locations.emitBinary(artifact), wasmText, artifact };
  } finally {
    binaryen.setDebugInfo(debugInfo);
    mod.dispose();
  }
}

function validate(mod: binaryen.Module): void {
  if (!mod.validate())
    throw new Error("Invalid Wasm generated from the typed program");
}
