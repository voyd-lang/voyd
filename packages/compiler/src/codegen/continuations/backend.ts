import type { FunctionView, IR } from "../../semantics/codegen-view/index.js";
import type { Program } from "../plan.js";
import type { Runtime } from "../runtime.js";
import type { SourceLocations } from "../source-map.js";

export type EmitBody = (runtime: Runtime, locations: SourceLocations) => void;

/** Control transfers are identified before choosing an activation layout.
 * A backend owns its lowered representation and registers the expressions
 * it will emit before the linker seals the module's site and string tables.
 * A native stack backend could keep the original structured body here.
 *
 * The module-level contract is the public outcome protocol plus internal
 * synchronous calls ($sync) and trap cleanup ($abortActive). Only the
 * backend knows how to capture, resume, unwind and dispatch an activation. */
export interface ContinuationBackend {
  prepare(input: {
    fn: FunctionView;
    suspends(node: IR): boolean;
    register(node: IR): void;
  }): EmitBody;
  helpers(program: Program): string;
  finish(runtime: Runtime): void;
}
