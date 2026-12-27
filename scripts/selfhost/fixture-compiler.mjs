import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

/** Select one SDK compiler for the portable and native fixture builders. */
export async function fixtureCompiler() {
  return loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
}
