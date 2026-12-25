import binaryen from "binaryen";

/** Binaryen stores optimization settings globally. Keep observable number
 * and trap semantics independent of other compilers in the same process. */
export function optimizeBinaryenModule(
  module: binaryen.Module,
  options: { preserveFrames?: string } = {},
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
    binaryen.setAlwaysInlineMaxSize(8);
    binaryen.setFlexibleInlineMaxSize(32);
    binaryen.setOneCallerInlineMaxSize(48);
    binaryen.setClosedWorld(false);
    binaryen.setFastMath(false);
    binaryen.setTrapsNeverHappen(false);
    if (options.preserveFrames) {
      binaryen.setPassArgument("no-inline", options.preserveFrames);
      module.runPasses(["no-inline"]);
    }
    module.optimize();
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
