import { createSdk, type VoydSdk } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";

// These suites exercise the SDK host contract. The two compilers expose
// different editor data and the host never needs to inspect it.
const stage = process.env.VOYD_SELFHOST_COMPILER;
export const sdk: VoydSdk<unknown> = stage
  ? await loadSelfHostedCompiler(stage)
  : createSdk();
