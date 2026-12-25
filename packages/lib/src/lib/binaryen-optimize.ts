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
    binaryen.setOptimizeLevel(2);
    // Favor build and execution time over size-only transformations.
    binaryen.setShrinkLevel(0);
    binaryen.setClosedWorld(false);
    binaryen.setFastMath(false);
    binaryen.setTrapsNeverHappen(false);
    if (options.preserveFrames) {
      binaryen.setPassArgument("no-inline", options.preserveFrames);
      module.runPasses(["no-inline"]);
    }
    module.optimize();

    // Many GC accessors are just a cast and a load after optimization.
    // Inline small bodies once, without rerunning the full optimizer on
    // every caller. Disable the separate allowance for large single uses.
    const limit = 8;
    binaryen.setAlwaysInlineMaxSize(limit);
    binaryen.setFlexibleInlineMaxSize(limit);
    binaryen.setOneCallerInlineMaxSize(0);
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
