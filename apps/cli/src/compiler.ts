import { createSdk } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

/** Select a single compiler for the entire command, including test runs. */
export async function compilerFor(path?: string) {
  if (path === "bootstrap") return createSdk({ compilerCache: "memory" });
  return loadSelfHostedCompiler(path);
}
