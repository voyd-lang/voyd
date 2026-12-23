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
  try {
    binaryen.setOptimizeLevel(2);
    binaryen.setShrinkLevel(1);
    binaryen.setClosedWorld(false);
    binaryen.setFastMath(false);
    binaryen.setTrapsNeverHappen(false);
    if (options.preserveFrames) {
      binaryen.setPassArgument("no-inline", options.preserveFrames);
      module.runPasses(["no-inline"]);
    }
    module.optimize();
  } finally {
    binaryen.setOptimizeLevel(optimize);
    binaryen.setShrinkLevel(shrink);
    binaryen.setClosedWorld(closedWorld);
    binaryen.setFastMath(fastMath);
    binaryen.setTrapsNeverHappen(trapsNeverHappen);
    binaryen.setPassArgument("no-inline", noInline);
  }
}
