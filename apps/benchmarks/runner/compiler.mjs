// Keep the two benchmark arms distinct when the ordinary SDK is
// self-hosted. "voyd" is the bootstrap control, "-selfhost" the checkout.
export async function benchmarkSdk(name) {
  if (name === "voyd-selfhost") {
    const { createSdk } = await import("@voyd-lang/sdk");
    return createSdk({ compilerCache: "none" });
  }
  if (name !== "voyd") throw Error("Unknown Voyd compiler target " + name);
  const { loadSelfHostedCompiler } = await import("@voyd-lang/sdk/selfhost");
  return loadSelfHostedCompiler(await benchmarkSeed(), {
    compilerCache: "none",
  });
}

export const voydTargets = ["voyd", "voyd-selfhost"];

// Import after building the workspaces. Verify the complete set against
// the repository pin before selecting a compiler for the SDK or CLI.
export async function benchmarkSeed() {
  const { pinned, readSeed } =
    await import("../../../scripts/selfhost/seed.mjs");
  await readSeed();
  return pinned;
}
