// Keep the original "voyd" target reproducible while the TypeScript
// compiler remains the bootstrap seed. Each target builds from source.
export async function benchmarkSdk(name) {
  if (name === "voyd-selfhost") {
    const { loadSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
    return loadSelfHostedCompiler(undefined, { compilerCache: "none" });
  }
  if (name !== "voyd") throw Error("Unknown Voyd compiler target " + name);
  const { createSdk } = await import("@voyd-lang/sdk");
  return createSdk({ compilerCache: "none" });
}

export const voydTargets = ["voyd", "voyd-selfhost"];
