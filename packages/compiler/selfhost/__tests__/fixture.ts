import type { CompileOptions } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

export const levels = ["none", "voyd", "release"] as const;

// Reuse one compiler per worker. The program suite selects a specific stage.
export async function compile({
  level,
  entryPath,
  ...options
}: Pick<CompileOptions, "source" | "instrument" | "emitWasmText"> & {
  entryPath: string;
  level: (typeof levels)[number];
}) {
  const sdk = await (compiler ??= loadSelfHostedCompiler(
    process.env.VOYD_SELFHOST_COMPILER,
  ));
  const result = await sdk.compile({
    ...options,
    optimizationLevel: level,
    entryPath: "/" + entryPath,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

let compiler: ReturnType<typeof loadSelfHostedCompiler> | undefined;
