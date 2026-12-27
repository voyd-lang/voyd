// Installed CLIs use the packaged compiler. The source CLI follows edits
// to the Voyd implementation, rebuilding stale outputs from the pinned seed.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint, readBuild, root, runtimeInputs } from "./inputs.mjs";

export function developmentCompiler() {
  const stage = join(buildRoot, "stage3.wasm");
  const shipped = join(root, "packages/sdk/dist/selfhost/compiler.wasm");
  const inputs = runtimeInputs();
  const sources = fingerprint(JSON.stringify(compilerSources()));
  for (const path of [stage, shipped]) {
    const build = readBuild(path);
    if (!matches(path, build.compiler)) continue;
    const sibling = (name) => join(dirname(path), name);
    if (
      !matches(sibling("analysis.wasm"), build.analysis) ||
      !matches(sibling("runtime.wasm"), build.runtime) ||
      !matches(sibling("runtime-instrumented.wasm"), build.instrumented)
    )
      continue;
    if (build.inputs === inputs && build.sources === sources) return path;
  }
  // Keep stdout binary-safe for "build --out -".
  execFileSync(
    process.execPath,
    [
      "--conditions=voyd-source",
      "--import",
      "tsx",
      "--import",
      "./scripts/testing/selfhost-only.mjs",
      "scripts/selfhost/bootstrap.mjs",
    ],
    { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
  );
  return stage;
}

function matches(path, expected) {
  try {
    return expected && fingerprint(readFileSync(path)) === expected;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
