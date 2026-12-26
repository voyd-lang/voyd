import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { createSdkCompilerAdapter } from "../../tests/conformance/src/current-compiler-adapter.js";

export async function createConformanceCompilerAdapter() {
  const path =
    process.env.VOYD_SELFHOST_COMPILER ??
    join(import.meta.dirname, "../../build/selfhost/stage3.wasm");
  return createSdkCompilerAdapter(await loadSelfHostedCompiler(path));
}
