import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ConformanceCompilerAdapter } from "./compiler-adapter.js";

/** Load a single implementation. External callers need no workspace SDK. */
export async function loadCompilerAdapter(): Promise<ConformanceCompilerAdapter> {
  const override = process.env.VOYD_CONFORMANCE_ADAPTER;
  const { createConformanceCompilerAdapter } = override
    ? await import(pathToFileURL(resolve(override)).href)
    : await import("./current-compiler-adapter.js");
  if (typeof createConformanceCompilerAdapter !== "function")
    throw new Error(
      "Expected createConformanceCompilerAdapter() in " + override,
    );
  const adapter = await createConformanceCompilerAdapter();
  if (typeof adapter?.compile !== "function")
    throw new Error("The compiler adapter must provide compile(options)");
  return adapter;
}
