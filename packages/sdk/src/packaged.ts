import { readCompilerFiles } from "@voyd-lang/lib/compiler-files.js";
import { fileURLToPath } from "node:url";
import type { SelfHostedInputs } from "./selfhost-core.js";

/** Cache immutable, verified inputs for ordinary SDKs. Every SDK owns
 * its compiler instance, declaration index and post-link cache. */
export function packagedInputs(): Promise<SelfHostedInputs> {
  return (pending ??= load().catch((error: unknown) => {
    pending = undefined;
    throw error;
  }));
}
let pending: Promise<SelfHostedInputs> | undefined;

async function load(): Promise<SelfHostedInputs> {
  const inputs = await readCompilerFiles(await defaultCompiler());
  return {
    ...inputs,
    compiler: await WebAssembly.compile(Uint8Array.from(inputs.compiler)),
  };
}

export async function defaultCompiler(): Promise<string> {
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
