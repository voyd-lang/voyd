import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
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
  const root = dirname(resolve(entry));
  const file = (name: string) => readFile(resolve(root, name));
  const [compiler, runtime, stamp] = await Promise.all([
    readFile(entry),
    file("runtime.wasm"),
    file("build.json").catch(optional),
  ]);
  const build = stamp && buildFor(stamp, compiler);
  const instrumentedRuntime =
    build?.instrumented === null
      ? undefined
      : await file("runtime-instrumented.wasm").catch(optional);
  if (build && digest(runtime) !== build.runtime)
    throw new Error("The selected compiler's runtime has changed");
  if (
    build &&
    instrumentedRuntime &&
    digest(instrumentedRuntime) !== build.instrumented
  )
    throw new Error("The selected compiler's instrumented runtime has changed");
  return createSelfHostedCompiler({
    compiler,
    runtime,
    instrumentedRuntime,
    compilerCache,
  });
}

function optional(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
  return undefined;
}

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

// Stages can be copied as standalone files. Only use a sibling build
// manifest when it belongs to this particular compiler.
function buildFor(stamp: Buffer, compiler: Uint8Array) {
  try {
    const build = JSON.parse(stamp.toString("utf8")) as {
      compiler?: string;
      runtime?: string;
      instrumented?: string | null;
    } | null;
    return build?.compiler === digest(compiler) ? build : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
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
