import { readFile } from "node:fs/promises";
import { createSdk } from "@voyd-lang/sdk";
import type { Options } from "./commands.js";
import { CompilationFailure } from "./diagnostics.js";
import { entryFile } from "./files.js";
import { withGrants } from "./grants.js";

type ListenerOptions = {
  host: string;
  client?: string;
  port?: number;
  requestOutput?: boolean;
  requestTime?: boolean;
  requestAdapter: string[];
};

export const serve = async (path: string, options: Options, listener: ListenerOptions) => {
  const entryPath = entryFile(path);
  const permissions = {
    allowOutput: listener.requestOutput,
    allowTime: listener.requestTime,
    allowAdapter: listener.requestAdapter,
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
      });
      if (!app.success) throw new CompilationFailure(app.diagnostics);
      const stop = () => { void app.close(); };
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
