import type binaryen from "binaryen";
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
 * The shared outcome protocol receives an opaque eqref via $makeRequest.
 * The backend supplies $resumeState, $cancelState, $pendingClauses and
 * $forkState. Only resume and cancellation consume that state. It also
 * supplies callback dispatch ($apply and $sync), synchronous guards
 * ($guardedUpdate, $guardedEdit and $guardedInitializer) and trap cleanup ($abortActive).
 * No other runtime helper inspects a saved activation. */
export interface ContinuationBackend {
  /** Tail-enter a fresh computation with native arguments. The caller has
   * no knowledge of activation layout, even for specialized host entries. */
  start(
    mod: binaryen.Module,
    target: string,
    args: binaryen.ExpressionRef[],
  ): binaryen.ExpressionRef;
  prepare(input: {
    fn: FunctionView;
    suspends(node: IR): boolean;
    register(node: IR): void;
  }): EmitBody;
  helpers(program: Program): string;
  finish(runtime: Runtime): void;
}
