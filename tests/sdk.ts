import { createSdk, type VoydSdk } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

// The host suite runs against the SDK default or an explicit build stage.
const stage = process.env.VOYD_SELFHOST_COMPILER;
export const sdk: VoydSdk<unknown> = stage
  ? await loadSelfHostedCompiler(stage)
  : createSdk();
