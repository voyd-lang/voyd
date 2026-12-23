import type { Analysis, CompileOptions } from "./api.js";
import { library } from "./library.generated.js";
import { link } from "./semantics/linker/index.js";
import { check } from "./semantics/check.js";
import { CompileError } from "./source.js";
export const bundledSources: Readonly<Record<string, string>> =
  Object.freeze(library);
export type * from "./api.js";
export { parse } from "./parser/index.js";

export const analyze = (options: CompileOptions): Analysis => {
  const analysis: Analysis = {
    modules: Object.create(null),
    definitions: [],
    references: [],
    diagnostics: [],
  };
  try {
    const program = link({ ...options, std: library }, analysis);
    analysis.sources = Object.fromEntries(
      program.modules.map((m) => [m.ast.span.file, m.source]),
    );
    analysis.view = check({ program, analysis, options });
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    analysis.diagnostics.push(error.diagnostic);
  }
  return analysis;
};
