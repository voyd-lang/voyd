import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/** The editor bundle contains only the analysis guest with its own
 * standard library. Verify it before any guest initializer can execute. */
export function analysisAsset() {
  const directory = import.meta.url.endsWith(".ts")
    ? developmentDirectory()
    : fileURLToPath(new URL("./selfhost/", import.meta.url));
  const bytes = readFileSync(join(directory, "analysis.wasm"));
  const build = JSON.parse(readFileSync(join(directory, "build.json"), "utf8"));
  if (createHash("sha256").update(bytes).digest("hex") !== build.analysis)
    throw new Error(
      "The packaged analysis.wasm has changed. Restore the verified analyzer and its build.json.",
    );
  return new WebAssembly.Module(Uint8Array.from(bytes));
}

function developmentDirectory() {
  const script = new URL(
    "../../../scripts/selfhost/development.mjs",
    import.meta.url,
  );
  const { developmentCompiler } = createRequire(import.meta.url)(
    fileURLToPath(script),
  );
  return dirname(developmentCompiler());
}
