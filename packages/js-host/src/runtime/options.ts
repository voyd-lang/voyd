import type { Operation } from "@voyd-lang/lib/abi.js";
import type { VoydPackageAdapter } from "@voyd-lang/package-adapter";
import type { Primitives, Span } from "../contract.js";
import type { Clock } from "./clock.js";

export type RunOptions = RequestGrants & {
  entryName: string;
  args?: readonly unknown[];
  /** JSON uses decimal strings for i64 and canonical base64 for Bytes. */
  argsFormat?: "host" | "json";
};

export type WasmRunOptions = RunOptions & {
  wasm: Uint8Array | WebAssembly.Module;
};

export type RequestGrants = {
  handlers?: Readonly<Record<string, EffectHandler>>;
  handlersByLabelSuffix?: Readonly<Record<string, EffectHandler>>;
  adapters?: readonly VoydPackageAdapter[];
  capabilities?: readonly string[];
  primitives?: Primitives;
  clock?: Clock;
  signal?: AbortSignal;
  onDetachedFailure?: (error: unknown) => void;
};

export type EffectHandler = (control: EffectControl, ...args: any[]) => unknown;
export type EffectControl = {
  readonly operation: Readonly<Operation>;
  readonly span: Readonly<Span>;
  readonly signal: AbortSignal;
  resume(value?: unknown): unknown;
  tail(value?: unknown): unknown;
  end(value?: unknown): unknown;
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
