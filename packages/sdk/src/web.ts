import {
  assertHttpLimits,
  type HttpExecutionLimits,
  runManaged,
  resolvePolicy,
  type Primitives,
  type LifecycleOptions,
  type SandboxOptions,
  type RequestGrants,
  type WasmRunOptions,
} from "@voyd-lang/js-host";
import type {
  Analysis,
  CompileOptions,
  CompileFailureResult,
  CompileSuccessResult,
  RunOptions,
  VoydSdk,
} from "./shared.js";
import { validateServerOptions } from "./sandbox.js";
import { listen, type RequestErrorHandler } from "./web/listener.js";
import { Router, type WebRoute, type WebStats } from "./web/router.js";
import type { OpenApiDocument } from "./web/schema.js";
import {
  resolveRequestPolicy,
  requestServices,
  type RequestServices,
} from "./web/scope.js";

export type { RequestInfo } from "./web/scope.js";
export type { WebPolicy } from "./web/metadata.js";

type ServerGrants = SandboxOptions &
  LifecycleOptions & {
    isolation?: never;
    limits?: HttpExecutionLimits;
  };

type ServerOptions = RequestServices & {
  /** Defaults to loopback. Set port 0 to request a fresh port from the OS. */
  host?: string;
  port?: number;
  entryName?: string;
  readinessTimeoutMs?: number;
  /** Grants for program startup only. */
  run?: ServerGrants & Pick<RunOptions, "args" | "argsFormat">;
  /** Grants for individual requests. No listener or route registration capability is inherited. */
  request?: ServerGrants;
  maxBodyBytes?: number;
  exposeOpenApi?: boolean;
  /** Optional bundled ES module served from /__voyd/client.js on VX pages. */
  client?: string | Uint8Array;
  onRequestError?: RequestErrorHandler;
};

export type ServeWebAppOptions = CompileOptions & ServerOptions;
export type ServeWebModuleOptions = ServerOptions &
  Pick<WasmRunOptions, "wasm">;
export type ServeWebAppSuccessResult<A = Analysis> = WebServer & {
  result: CompileSuccessResult<A>;
};
export type WebServer = {
  success: true;
  host: string;
  port: number;
  url: string;
  ready: Promise<void>;
  closed: Promise<unknown>;
  close(reason?: unknown): Promise<void>;
  openapi: OpenApiDocument;
  routes: readonly WebRoute[];
  stats: Readonly<WebStats>;
};
export type ServeWebAppResult<A = Analysis> =
  | ServeWebAppSuccessResult<A>
  | CompileFailureResult<A>;

/** Compile an ordinary Voyd entry and explicitly grant its HTTP listener. */
export async function serveWebApp<A>(
  options: ServeWebAppOptions,
  compile: VoydSdk<A>["compile"],
): Promise<ServeWebAppResult<A>> {
  const grants = serverGrants(options);
  const result = await compile(options);
  if (!result.success) return result;
  const server = await serve(options, grants, result.module);
  return { ...server, result };
}

/** Grant an HTTP listener to an already compiled artifact, without loading the compiler. */
export function serveWebModule({
  wasm,
  ...options
}: ServeWebModuleOptions): Promise<WebServer> {
  return serve(options, serverGrants(options), wasm);
}

function serverGrants({ run = {}, request = {}, ...options }: ServerOptions) {
  const services = requestServices(options);
  const prepare = (
    options: NonNullable<ServerOptions["request"]>,
    startup: boolean,
  ): RequestGrants => {
    validateServerOptions(options, startup);
    if (options.isolation !== undefined)
      throw new TypeError(
        "Worker limits cannot be enforced on an in-process HTTP listener",
      );
    const { signal, onDetachedFailure } = options;
    const policy = startup
      ? resolvePolicy(options)
      : resolveRequestPolicy(options);
    assertHttpLimits(policy.limits);
    if (!startup && services?.redact && onDetachedFailure)
      return {
        signal,
        policy,
        onDetachedFailure: () => onDetachedFailure(new Error("Request failed")),
      };
    return { signal, onDetachedFailure, policy };
  };
  return {
    run: prepare(run, true),
    request: prepare(request, false),
    services,
  };
}

async function serve(
  options: ServerOptions,
  grants: ReturnType<typeof serverGrants>,
  wasm: WasmRunOptions["wasm"],
): Promise<WebServer> {
  const {
    host = "127.0.0.1",
    entryName = "main",
    run,
    readinessTimeoutMs = 5000,
  } = options;
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) {
    throw new TypeError("maxBodyBytes must be a nonnegative integer");
  }
  const router = new Router({
    maxBodyBytes,
    request: grants.request,
    services: grants.services,
    client: options.client,
    exposeOpenApi: options.exposeOpenApi,
  });
  const ready = Promise.withResolvers<number>();
  const shutdown = new AbortController();
  let listener: Promise<void> | undefined;
  let serving = false;
  const primitives: Primitives = {
    ...router.primitives(),
    async web_serve(ctx, _site, [requestedPort, register]) {
      if (serving) throw new Error("A web application may bind one listener");
      serving = true;
      const signal = ctx.signal
        ? AbortSignal.any([ctx.signal, shutdown.signal])
        : shutdown.signal;
      await router.register(ctx, register);
      listener = listen({
        host,
        port: options.port ?? requestedPort,
        router,
        signal,
        listening: ready.resolve,
        onRequestError: options.onRequestError,
      });
      await listener;
    },
  };

  const started = runManaged({
    ...grants.run,
    entryName,
    args: run?.args,
    argsFormat: run?.argsFormat,
    primitives,
    wasm,
  });
  const closed = started.outcome.finally(async () => {
    shutdown.abort();
    // Runtime cancellation detaches a suspended primitive immediately. The
    // listener still owns the port until its shutdown and active work finish.
    await listener?.catch(() => undefined);
    router.dispose();
  });
  const timeout = setTimeout(() => {
    ready.reject(new Error("Timed out waiting for Voyd to serve HTTP"));
  }, readinessTimeoutMs);
  try {
    // Observe both early failures and early successful returns.
    const port = await Promise.race([
      ready.promise,
      closed.then((): never => {
        throw new Error("Web app exited before calling serve");
      }),
    ]);
    const hostname = host.includes(":") ? "[" + host + "]" : host;
    return {
      success: true,
      host,
      port,
      url: "http://" + hostname + ":" + port,
      ready: Promise.resolve(),
      closed,
      openapi: router.api.document,
      routes: router.routes,
      stats: router.stats,
      async close(reason) {
        shutdown.abort(reason);
        await closed;
      },
    };
  } catch (error) {
    shutdown.abort(error);
    started.cancel(error);
    await closed.catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
