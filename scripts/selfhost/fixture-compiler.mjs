import { createSdk } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

/** Select one SDK compiler for the portable and native fixture builders. */
export async function fixtureCompiler() {
  const path = process.env.VOYD_SELFHOST_COMPILER;
  return path ? loadSelfHostedCompiler(path) : createSdk();
}
