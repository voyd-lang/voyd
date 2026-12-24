import { readFile } from "node:fs/promises";
import { createSdk, type CompileSuccessResult } from "@voyd-lang/sdk";
import { serveWebModule, type ServeWebModuleOptions } from "@voyd-lang/sdk/web";
import type { Options } from "./commands.js";
import {
  checkCompilation,
  CompilationFailure,
  reportError,
} from "./diagnostics.js";
import { entryFile } from "./files.js";
import { withGrants } from "./grants.js";

export type ListenerOptions = {
  maxBodyBytes?: number;
  openapi?: boolean;
  host: string;
  client?: string;
  port?: number;
  requestOutput?: boolean;
  requestTime?: boolean;
  requestAdapter: string[];
  requestCapability: string[];
};

export const serve = async (
  path: string,
  options: Options,
  listener: ListenerOptions,
) => {
  if (options.runtime === "native") {
    const { runNative } = await import("./native.js");
    return runNative(path, options, listener);
  }
  const entryPath = entryFile(path);
  const wasm = entryPath.endsWith(".wasm")
    ? await readFile(entryPath)
    : undefined;
  const permissions = {
    request: true,
    wasm,
    debug: options.debug,
    allowOutput: listener.requestOutput,
    allowTime: listener.requestTime,
    allowAdapter: listener.requestAdapter,
    allowCapability: listener.requestCapability,
  };
  await withGrants(entryPath, { ...options, wasm }, (run) =>
    withGrants(entryPath, permissions, async (request) => {
      let compiled: CompileSuccessResult | undefined;
      const server: Omit<ServeWebModuleOptions, "wasm"> = {
        entryName: options.entry,
        host: listener.host,
        exposeOpenApi: listener.openapi,
        maxBodyBytes: listener.maxBodyBytes,
        port: listener.port,
        client: listener.client ? await readFile(listener.client) : undefined,
        run: { ...run, args: options.args?.values, argsFormat: "json" },
        request,
        onRequestError(error, { method, path }) {
          console.error(`${method} ${path} failed`);
          reportError(error, {
            debug: options.debug,
            request: true,
            wasm: wasm ?? compiled?.wasm,
            sources: compiled?.analysis.sources,
          });
        },
      };
      const fromSource = async () => {
        const app = await createSdk().serveWebApp({
          ...server,
          entryPath,
          pkgDirs: options.pkgDir,
          optimizationLevel: options.opt ? "release" : options.optLevel,
        });
        if (!app.success)
          throw new CompilationFailure(app.diagnostics, app.analysis.sources);
        compiled = app.result;
        checkCompilation(compiled);
        return app;
      };
      const app = wasm
        ? await serveWebModule({ ...server, wasm })
        : await fromSource();
      const stop = () => {
        // app.closed below propagates the same rejection.
        void app.close().catch(() => undefined);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        await app.ready;
        console.log(`Listening on ${app.url}`);
        await app.closed;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    }),
  );
};
