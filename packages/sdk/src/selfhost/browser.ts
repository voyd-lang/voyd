import {
  createSelfHostedCore,
  type SelfHostedInputs,
} from "../selfhost-core.js";
import { loadMemorySources } from "../sources.js";
import type { CreateSdkOptions } from "../shared.js";
import { isolate } from "../worker/browser.js";
import { program } from "../program.js";

export type * from "../selfhost-core.js";

/** Use the compiler in memory, including inside a Web Worker. */
export function createSelfHostedCompiler(inputs: SelfHostedInputs) {
  return createSelfHostedCore(inputs, loadMemorySources, isolate);
}

/** Bind browser execution to already compiled instructions, for example
 * a Voyd module transferred from a compiler worker. No compiler is loaded. */
export function programFromModule(module: WebAssembly.Module) {
  return program(module, isolate);
}

/** Load trusted compiler assets from a browser or worker. The URLs can
 * come from a bundler, including deployments under a path prefix. */
export async function loadSelfHostedCompiler({
  compilerCache,
  compilerUrl,
  runtimeUrl,
  instrumentedRuntimeUrl,
}: CreateSdkOptions & {
  compilerUrl: string | URL;
  runtimeUrl: string | URL;
  instrumentedRuntimeUrl?: string | URL;
}) {
  const [compiler, runtime, instrumentedRuntime] = await Promise.all([
    moduleFrom(compilerUrl),
    bytesFrom(runtimeUrl),
    instrumentedRuntimeUrl ? bytesFrom(instrumentedRuntimeUrl) : undefined,
  ]);
  return createSelfHostedCompiler({
    compiler,
    runtime,
    instrumentedRuntime,
    compilerCache,
  });
}

async function asset(url: string | URL) {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      `Failed to load compiler asset ${url} (HTTP ${response.status})`,
    );
  return response;
}

async function bytesFrom(url: string | URL) {
  return new Uint8Array(await (await asset(url)).arrayBuffer());
}

async function moduleFrom(url: string | URL) {
  const response = await asset(url);
  if (
    response.headers.get("content-type")?.toLowerCase() === "application/wasm"
  )
    return WebAssembly.compileStreaming(response);
  return WebAssembly.compile(await response.arrayBuffer());
}
