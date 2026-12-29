import type {
  ExecutionLimits,
  InvocationOptions,
  OperationContract,
  RunStats,
  Span,
  WasmRunOptions,
} from "@voyd-lang/js-host";
import type { Operation } from "@voyd-lang/lib/abi.js";
import type { VoydExternalFunctionContract } from "@voyd-lang/package-adapter";
import type { Failure } from "./errors.js";

export type Operations = Map<string, OperationContract | undefined>;
export type Provider = {
  portable: boolean;
  external: VoydExternalFunctionContract;
  operations: Operations;
};

/** Only data and the explicitly granted method names cross the boundary.
 * Adapter code, handler closures and the deadline stay with the owner. */
export type Start = Pick<
  InvocationOptions,
  "entryName" | "args" | "argsFormat"
> & {
  type: "start";
  wasm: WasmRunOptions["wasm"];
  measure: boolean;
  limits: ExecutionLimits;
  operations: Operations;
  externals: Map<string, Provider>;
  schedule: boolean;
};
export type Request =
  | {
      type: "operation";
      via?: string;
      operation: Operation;
      span: Span;
      args: unknown[];
    }
  | { type: "external"; key: string; args: unknown[] }
  | { type: "yield" };
export type Answer =
  | { value: unknown; ending?: boolean; exitCode?: number }
  | { error: Failure };

export type ToWorker =
  | Start
  | { type: "answer"; id: number; answer: Answer }
  | {
      type: "perform";
      id: number;
      parent: number;
      index: number;
      args: unknown[];
    };
export type FromWorker =
  | (Request & { id: number })
  | { type: "sync"; key: string; args: unknown[]; buffer: SharedArrayBuffer }
  | { type: "read"; buffer: SharedArrayBuffer }
  | { type: "cancel"; id: number }
  | { type: "performed"; id: number; answer: Answer }
  | { type: "stats"; stats: RunStats }
  | { type: "detached"; error: Failure }
  | { type: "done"; stats?: RunStats; answer: Answer };
