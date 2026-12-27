import { createSdk } from "./node.js";
import type { CompileOptions } from "./shared.js";

/** A fresh compilation. Keep one SDK for successive revisions. */
export const compile = (options: CompileOptions) =>
  createSdk().compile(options);

// Keep synchronous editor queries on the direct Node entry point. The
// compile result's analysis is a build summary, not an editor snapshot.
export {
  analyze,
  bundledSources,
  createAnalysisSession,
  parse,
  ParseError,
  type Analysis,
  type AnalysisOptions,
  type AnalysisSession,
} from "./analysis.js";
export type * from "./shared.js";
