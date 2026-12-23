import { analyze } from "./analysis.js";
import type { CompileOptions, CompileResult } from "./api.js";
import { emit } from "./codegen/index.js";
export * from "./analysis.js";

export function compile(options:CompileOptions):CompileResult {
  const analysis=analyze(options);
  const {view,diagnostics}=analysis;
  if(!view || diagnostics.some(d=>d.severity==="error")) return {success:false,diagnostics,analysis};
  const output=emit(view,{...options,sources:new Map(Object.entries(analysis.sources??{}))});
  return {success:true,...output,analysis,diagnostics};
}
