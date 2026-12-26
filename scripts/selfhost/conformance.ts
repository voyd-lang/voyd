import assert from "node:assert/strict";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import type { ConformanceCompilerAdapter } from "../../tests/conformance/src/compiler-adapter.js";
import { createSdkCompilerAdapter } from "../../tests/conformance/src/current-compiler-adapter.js";

export async function createConformanceCompilerAdapter(): Promise<ConformanceCompilerAdapter> {
  const path =
    process.env.VOYD_SELFHOST_COMPILER ??
    join(import.meta.dirname, "../../build/selfhost/stage3.wasm");
  const sdk = await loadSelfHostedCompiler(path);
  const release = createSdkCompilerAdapter(sdk);
  const linked = createSdkCompilerAdapter({
    compile: (request) =>
      sdk.compile({ ...request, optimizationLevel: "voyd" }),
  });

  // Replay the deterministic host scenarios on both sides of Binaryen.
  // Each optimized fixture is still compiled just once per level.
  return {
    async compile(request) {
      const result = await release.compile(request);
      if (!request.optimize) return result;
      const before = await linked.compile(request);
      assert.equal(
        before.success,
        result.success,
        "Post-link changed compilation status",
      );
      if (!before.success || !result.success) {
        assert.deepEqual(before, result);
        return result;
      }
      return {
        ...result,
        program: {
          async run(options) {
            const expected = await before.program.run(options);
            const actual = await result.program.run(options);
            assert.deepEqual(
              actual,
              expected,
              "Post-link changed " + options.entryName,
            );
            return actual;
          },
        },
      };
    },
    async measure(request) {
      const stats = await release.measure!(request);
      if (request.optimize)
        assert.deepEqual(stats, await linked.measure!(request));
      return stats;
    },
  };
}
