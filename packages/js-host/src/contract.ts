import type { RequestGrants } from "./runtime/options.js";
import type { Artifact, Metrics, Site, Span } from "@voyd-lang/lib/abi.js";
export type { Artifact, Metrics, Site, Span };
export type Closure = { target: string; captures: unknown[] };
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
  panic(span: Span, message: string): never;
};
export type Primitive = (ctx: Context, site: Site, args: any[]) => unknown;
export type Primitives = Record<string, Primitive>;
