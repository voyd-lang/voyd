import { readCompilerFiles } from "@voyd-lang/lib/compiler-files.js";
import { fileURLToPath } from "node:url";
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

async function defaultCompiler(): Promise<string> {
  // Source builds track the checkout. An installed SDK always uses its
  // own verified compiler regardless of the current working directory.
  if (import.meta.url.endsWith(".ts")) {
    const script = new URL(
      "../../../scripts/selfhost/development.mjs",
      import.meta.url,
    );
    const { developmentCompiler } = await import(script.href);
    return developmentCompiler();
  }
  return fileURLToPath(new URL("./selfhost/compiler.wasm", import.meta.url));
}
