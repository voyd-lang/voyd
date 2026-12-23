import { analyze } from "./analysis.js";
import type { CompileOptions, CompileResult } from "./api.js";
import { emit } from "./codegen/index.js";
import { CompileError } from "./source.js";

export * from "./analysis.js";

export function compile(options: CompileOptions): CompileResult {
  const analysis = analyze(options);
  const { view, diagnostics } = analysis;
  if (!view || diagnostics.some((d) => d.severity === "error"))
    return { success: false, diagnostics, analysis };
  try {
    const sources = new Map(Object.entries(analysis.sources ?? {}));
    const output = emit(view, { ...options, sources });
    return { success: true, ...output, analysis, diagnostics };
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    diagnostics.push(error.diagnostic);
    return { success: false, diagnostics, analysis };
  }
}
