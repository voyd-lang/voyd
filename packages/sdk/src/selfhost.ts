import { readCompilerFiles } from "@voyd-lang/lib/compiler-files.js";
import { defaultCompiler } from "./packaged.js";
import { webHost } from "./node-host.js";
import { loadNodeSources } from "./node-sources.js";
import {
  createSelfHostedCore,
  type SelfHostedInputs,
} from "./selfhost-core.js";
import type { CreateSdkOptions } from "./shared.js";
import { isolate } from "./worker/node.js";

export type * from "./selfhost-core.js";

/** Create a Node SDK backed by a trusted Voyd compiler and matching runtime. */
export function createSelfHostedCompiler(inputs: SelfHostedInputs) {
  const core = createSelfHostedCore(inputs, loadNodeSources, isolate);
  return { ...core, ...webHost(core.compile) };
}

/** Load the packaged compiler or a trusted bootstrap stage with matching runtime objects. */
export async function loadSelfHostedCompiler(
  path?: string,
  { compilerCache }: CreateSdkOptions = {},
) {
  if (path === "bootstrap")
    throw new Error(
      "The TypeScript bootstrap option has been retired. Omit it to use the packaged Voyd compiler or select a trusted compiler.wasm path.",
    );
  const entry = path ?? (await defaultCompiler());
  const { compiler, runtime, instrumentedRuntime } = await readCompilerFiles(
    entry,
    {
      allowStandalone: path !== undefined,
    },
  );
  return createSelfHostedCompiler({
    compiler,
    runtime,
    instrumentedRuntime,
    compilerCache,
  });
}
