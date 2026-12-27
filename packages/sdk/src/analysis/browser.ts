import { analysisEngine } from "./core.js";
import { loadMemorySources } from "../sources.js";

/** Load trusted analyzer code once, then use synchronous editor queries
 * with virtual files or a caller-supplied reader. */
export async function loadAnalysis(url: string | URL) {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error("Failed to load analyzer (HTTP " + response.status + ")");
  return createAnalysis(
    await WebAssembly.compile(await response.arrayBuffer()),
  );
}

export function createAnalysis(module: WebAssembly.Module) {
  return analysisEngine(module, loadMemorySources);
}
export { ParseError } from "./core.js";
export type * from "./core.js";
