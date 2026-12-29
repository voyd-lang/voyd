import type { Operation } from "@voyd-lang/lib/abi.js";
import type { ResolvedPolicy } from "../grants/policy.js";
import type { SandboxOptions } from "../grants/types.js";
import type { Primitives, Span } from "../contract.js";

export type InvocationOptions = LifecycleOptions & {
  entryName: string;
  args?: readonly unknown[];
  /** JSON uses decimal strings for i64 and canonical base64 for Bytes. */
  argsFormat?: "host" | "json";
};

export type LifecycleOptions = {
  signal?: AbortSignal;
  onDetachedFailure?: (error: unknown) => void;
};

export type RunOptions = InvocationOptions & SandboxOptions;

export type RequestGrants = LifecycleOptions & {
  policy?: ResolvedPolicy;
  primitives?: Primitives;
};

export type WasmRunOptions = RunOptions &
  RequestGrants & {
    wasm: Uint8Array | WebAssembly.Module;
  };

export type EffectHandler = (control: EffectControl, ...args: any[]) => unknown;
export type EffectControl = {
  readonly operation: Readonly<Operation>;
  readonly span: Readonly<Span>;
  readonly signal: AbortSignal;
  resume(value?: unknown): unknown;
  tail(value?: unknown): unknown;
  end(value?: unknown): unknown;
  /** Terminate the invocation independently of the entry return type. */
  exit(code: number): unknown;
};

export type RunStats = {
  pendingContinuations: number;
  spawnedTasks: number;
  activeTasks: number;
};

export type ManagedRun = {
  readonly detachedFailures: readonly unknown[];
  stats(): Readonly<RunStats>;
  outcome: Promise<unknown>;
  cancel(reason?: unknown): void;
};
