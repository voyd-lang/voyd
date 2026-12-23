import { readFile } from "node:fs/promises";
import { createSdk } from "@voyd-lang/sdk";
import type { Options } from "./commands.js";
import {
  checkCompilation,
  CompilationFailure,
  reportError,
} from "./diagnostics.js";
import { entryFile } from "./files.js";
import { withGrants } from "./grants.js";

type ListenerOptions = {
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
  const entryPath = entryFile(path);
  const permissions = {
    request: true,
    debug: options.debug,
    allowOutput: listener.requestOutput,
    allowTime: listener.requestTime,
    allowAdapter: listener.requestAdapter,
    allowCapability: listener.requestCapability,
  };
  await withGrants(entryPath, options, (run) =>
    withGrants(entryPath, permissions, async (request) => {
      const app = await createSdk().serveWebApp({
        entryPath,
        entryName: options.entry,
        pkgDirs: options.pkgDir,
        optimizationLevel: options.opt ? "release" : options.optLevel,
        host: listener.host,
        port: listener.port,
        client: listener.client ? await readFile(listener.client) : undefined,
        run,
        request,
        onRequestError(error, { method, path }) {
          console.error(`${method} ${path} failed`);
          reportError(error, {
            debug: options.debug,
            request: true,
            wasm: compiled.wasm,
            sources: compiled.analysis.sources,
          });
        },
      });
      if (!app.success)
        throw new CompilationFailure(app.diagnostics, app.analysis.sources);
      const compiled = app.result;
      checkCompilation(compiled);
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
