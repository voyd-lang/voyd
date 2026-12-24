import type { RequestScope } from "./request-scope.js";
import type { RequestGrants } from "./runtime/options.js";
import type {
  ArraySlot,
  Artifact,
  Metrics,
  ScalarSlot,
  Site,
  Span,
} from "@voyd-lang/lib/abi.js";
export type { ArraySlot, Artifact, Metrics, ScalarSlot, Site, Span };
export type Closure = { target: string; captures: unknown[] };
export type ScalarCallback = {
  inputs: readonly ScalarSlot[];
  results: readonly ScalarSlot[];
  invoke(values: readonly number[]): readonly number[];
};
export type RequestCallback = {
  inputs: readonly ScalarSlot[];
  arrays: readonly ArraySlot[];
  results: readonly ScalarSlot[];
  /** Runs with this request's grants and cancellation boundary. The return value is always the final
   * projection, never an intermediate operation or a request handle. */
  invoke(
    scope: RequestScope,
    values: readonly number[],
    arrays?: readonly (readonly number[])[],
  ): Promise<readonly number[]>;
};
export type PreparedCallback = {
  /** Uses the same values as Context.invoke and completes synchronously. */
  invoke(args: unknown[]): unknown;
  scalar?: ScalarCallback;
};
export type Place<T = unknown> = { get(): T; set(value: T): void };
export type Context = {
  signal?: AbortSignal;
  withRequest?<T>(
    grants: RequestGrants,
    work: (ctx: Context) => Promise<T>,
  ): Promise<T>;
  artifact: Artifact;
  metrics: Metrics;
  invoke(fn: Closure, args: unknown[]): unknown;
  invokeSync(fn: Closure, args: unknown[]): unknown;
  /** Resolve once at registration. Hosts without the optional ABI can decline. */
  prepareCallback?(fn: Closure): PreparedCallback | undefined;
  prepareRequestCallback?(fn: Closure): RequestCallback | undefined;
  panic(span: Span, message: string): never;
};
export type Primitive = (ctx: Context, site: Site, args: any[]) => unknown;
export type Primitives = Record<string, Primitive>;
