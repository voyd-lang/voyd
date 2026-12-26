import binaryen from "binaryen";
import { link } from "./wasm/link.js";
import { optimizeBinaryenModule } from "@voyd-lang/lib/binaryen-optimize.js";
import type {
  Artifact,
  ProgramCodegenView,
} from "../semantics/codegen-view/index.js";
import { gcContinuations } from "./continuations/gc.js";
import { Program } from "./plan.js";
import { Runtime } from "./runtime.js";
import { emitScalarEntries } from "./scalar-entry.js";
import { SourceLocations } from "./source-map.js";
import { elideSnapshots } from "./elide-snapshots.js";
import { specializeCollections } from "./specialize-collections.js";
import { specializeTraits } from "./specialize-traits.js";

export type EmitOptions = {
  optimize?: boolean;
  optimizeWasm?: boolean;
  instrument?: boolean;
  emitWasmText?: boolean;
  sources?: ReadonlyMap<string, string>;
};

export function emit(
  view: ProgramCodegenView,
  options: EmitOptions = {},
): { wasm: Uint8Array; wasmText?: string; artifact: Artifact } {
  const lowered = options.optimize
    ? elideSnapshots(specializeCollections(specializeTraits(view)))
    : view;
  const program = new Program(lowered, options, gcContinuations);
  const mod = link(program);
  const debugInfo = binaryen.getDebugInfo();
  try {
    binaryen.setDebugInfo(!!options.sources);
    const runtime = new Runtime(mod, program);
    const locations = new SourceLocations(mod, options.sources);
    for (const body of program.bodies) body.emit(runtime, locations);
    if (program.optimize) emitScalarEntries(runtime);
    program.backend.finish(runtime);
    validate(mod);
    mod.runPasses(["remove-unused-module-elements"]);
    validate(mod);
    if (options.optimize && options.optimizeWasm !== false) {
      // Source maps describe concrete Wasm frames. Preserve the program's
      // call sites while still allowing runtime helpers to inline.
      optimizeBinaryenModule(mod, {
        preserveFrames: options.sources
          ? Program.sourcePrefix + "*"
          : undefined,
        // Avoid duplicating growth and snapshot detachment in hot array
        // operations, even in builds that omit source maps.
        keepOutOfLine: "ring.replace",
      });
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
