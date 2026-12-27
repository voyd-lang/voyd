import { analysisEngine } from "./analysis/core.js";
import { analysisAsset } from "./analysis-asset.js";
import { loadNodeSources } from "./node-sources.js";

/** Node editor queries are synchronous. Importing this subpath loads
 * only the verified analyzer, without instantiating a compiler backend. */
export const { analyze, parse, createAnalysisSession, bundledSources } =
  analysisEngine(analysisAsset(), loadNodeSources);
export { ParseError } from "./analysis/core.js";
export type * from "./analysis/core.js";
