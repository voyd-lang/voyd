import { compile as seed, type CompileOptions } from "../../pipeline.js";

// Exercise the same language passes with and without Binaryen. The
// regular suite uses the seed and test:selfhost supplies the guest.
export const levels = ["none", "voyd", "release"] as const;

export async function compile({
  level,
  ...options
}: Pick<
  CompileOptions,
  "entryPath" | "source" | "instrument" | "emitWasmText"
> & {
  level: (typeof levels)[number];
}) {
  const stage = process.env.VOYD_SELFHOST_COMPILER;
  if (!stage)
    return seed({
      ...options,
      optimize: level !== "none",
      optimizeWasm: level === "release",
    });
  const { loadSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
  const sdk = await (guest ??= loadSelfHostedCompiler(stage));
  return sdk.compile({
    ...options,
    optimizationLevel: level,
    entryPath: "/" + options.entryPath,
  });
}

let guest:
  | ReturnType<typeof import("@voyd-lang/sdk/selfhost").loadSelfHostedCompiler>
  | undefined;
