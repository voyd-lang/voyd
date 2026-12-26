import binaryen from "binaryen";

/** Binaryen stores optimization settings globally. Keep observable number
 * and trap semantics independent of other compilers in the same process. */
export function optimizeBinaryenModule(
  module: binaryen.Module,
  options: {
    linked?: boolean;
    preserveFrames?: string;
    keepOutOfLine?: string | readonly string[];
  } = {},
): void {
  const optimize = binaryen.getOptimizeLevel();
  const shrink = binaryen.getShrinkLevel();
  const closedWorld = binaryen.getClosedWorld();
  const fastMath = binaryen.getFastMath();
  const trapsNeverHappen = binaryen.getTrapsNeverHappen();
  const noInline = binaryen.getPassArgument("no-inline");
  const always = binaryen.getAlwaysInlineMaxSize();
  const flexible = binaryen.getFlexibleInlineMaxSize();
  const oneCaller = binaryen.getOneCallerInlineMaxSize();
  try {
    // Use the cheaper speed pipeline, then inline once after the GC
    // helpers have been simplified. Bound both phases, including functions
    // with one caller, independently of the embedding application's flags.
    binaryen.setOptimizeLevel(1);
    binaryen.setShrinkLevel(0);
    binaryen.setAlwaysInlineMaxSize(32);
    binaryen.setFlexibleInlineMaxSize(32);
    binaryen.setOneCallerInlineMaxSize(48);
    binaryen.setClosedWorld(false);
    binaryen.setFastMath(false);
    binaryen.setTrapsNeverHappen(false);
    // Each pass marks matching functions before the next pattern replaces
    // Binaryen's process-wide argument.
    const helpers =
      typeof options.keepOutOfLine === "string"
        ? [options.keepOutOfLine]
        : (options.keepOutOfLine ?? []);
    for (const pattern of [options.preserveFrames, ...helpers]) {
      if (!pattern) continue;
      binaryen.setPassArgument("no-inline", pattern);
      module.runPasses(["no-inline"]);
    }
    // The Voyd linker has already pruned the module, specialized storage
    // and folded the IR. Clean up lowered control flow and locals before
    // inlining, without repeating the general-purpose -O1 pipeline.
    if (options.linked)
      module.runPasses(["dce", "simplify-locals-nostructure", "vacuum"]);
    else module.optimize();
    // Clean up the introduced locals without reoptimizing entire callers.
    module.runPasses(["inlining", "simplify-locals-nostructure", "vacuum"]);
  } finally {
    binaryen.setOptimizeLevel(optimize);
    binaryen.setShrinkLevel(shrink);
    binaryen.setClosedWorld(closedWorld);
    binaryen.setFastMath(fastMath);
    binaryen.setTrapsNeverHappen(trapsNeverHappen);
    binaryen.setPassArgument("no-inline", noInline);
    binaryen.setAlwaysInlineMaxSize(always);
    binaryen.setFlexibleInlineMaxSize(flexible);
    binaryen.setOneCallerInlineMaxSize(oneCaller);
  }
}
