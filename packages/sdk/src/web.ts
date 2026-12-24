import {
  runManaged,
  type Primitives,
  type RequestGrants,
  type WasmRunOptions,
} from "@voyd-lang/js-host";
import type {
  CompileOptions,
  CompileResult,
  CompileSuccessResult,
  RunOptions,
  VoydSdk,
} from "./shared.js";
import { listen, type RequestErrorHandler } from "./web/listener.js";
import { Router, type WebRoute, type WebStats } from "./web/router.js";
import type { OpenApiDocument } from "./web/schema.js";

type ServerOptions = {
  /** Defaults to loopback. Set port 0 to request a fresh port from the OS. */
  host?: string;
  port?: number;
  entryName?: string;
  readinessTimeoutMs?: number;
  /** Grants for program startup only. */
  run?: Omit<RunOptions, "entryName">;
  /** Grants for individual requests. No listener or route registration capability is inherited. */
  request?: RequestGrants;
  maxBodyBytes?: number;
  exposeOpenApi?: boolean;
  /** Optional bundled ES module served from /__voyd/client.js on VX pages. */
  client?: string | Uint8Array;
  onRequestError?: RequestErrorHandler;
};

export type ServeWebAppOptions = CompileOptions & ServerOptions;
export type ServeWebModuleOptions = ServerOptions &
  Pick<WasmRunOptions, "wasm">;
export type ServeWebAppSuccessResult = WebServer & {
  result: CompileSuccessResult;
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
export type ServeWebAppResult =
  | ServeWebAppSuccessResult
  | Extract<CompileResult, { success: false }>;

/** Compile an ordinary Voyd entry and explicitly grant its HTTP listener. */
export async function serveWebApp(
  options: ServeWebAppOptions,
  compile: VoydSdk["compile"],
): Promise<ServeWebAppResult> {
  const result = await compile(options);
  if (!result.success) return result;
  const server = await serve(options, result.runManaged);
  return { ...server, result };
}

/** Grant an HTTP listener to an already compiled artifact, without loading the compiler. */
export function serveWebModule({
  wasm,
  ...options
}: ServeWebModuleOptions): Promise<WebServer> {
  return serve(options, (run) => runManaged({ ...run, wasm }));
}

async function serve(
  options: ServerOptions,
  start: CompileSuccessResult["runManaged"],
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
    request: options.request,
    client: options.client,
    exposeOpenApi: options.exposeOpenApi,
  });
  const ready = Promise.withResolvers<number>();
  const shutdown = new AbortController();
  let listener: Promise<void> | undefined;
  let serving = false;
  const primitives: Primitives = {
    ...run?.primitives,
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

  const started = start({ ...run, entryName, primitives });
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
