import { readFile } from "node:fs/promises";
import { openAuthService, type InvocationOptions } from "@voyd-lang/sdk";
import { assertHttpLimits } from "@voyd-lang/sdk/js-host";
import { serveWebModule, type ServeWebModuleOptions } from "@voyd-lang/sdk/web";
import { authBinary } from "./auth-binary.js";
import { reportError } from "./diagnostics.js";
import type { Authority, ExecutionContext } from "./grants.js";
import { parseFile } from "./policy.js";

export type ListenerOptions = {
  maxBodyBytes?: number;
  openapi?: boolean;
  host: string;
  client?: string;
  web?: string;
  auth?: string;
  port?: number;
};

export async function serve({
  context,
  listener,
  call,
  run,
  request,
  auth: config,
}: {
  context: ExecutionContext;
  listener: ListenerOptions;
  call: InvocationOptions;
  run: Authority;
  request: Authority;
  auth?: { path: string };
}) {
  const { wasm, module, sources, debug } = context;
  const web = listener.web
    ? (parseFile(await readFile(listener.web)) as ServeWebModuleOptions["web"])
    : undefined;
  const options: ServeWebModuleOptions = {
    wasm: module,
    entryName: call.entryName,
    host: listener.host,
    port: listener.port,
    maxBodyBytes: listener.maxBodyBytes,
    exposeOpenApi: listener.openapi,
    client: listener.client ? await readFile(listener.client) : undefined,
    run: { ...serverScope(run), args: call.args, argsFormat: call.argsFormat },
    request: serverScope(request),
    web,
    onRequestError(error, { method, path }) {
      console.error(`${method} ${path} failed`);
      reportError(error, { debug, request: true, wasm, sources });
    },
  };
  if (!config) return listen(options);
  const auth = openAuthService({ binary: await authBinary(), config });
  try {
    await auth.ready;
    await listen({ ...options, auth });
  } finally {
    await auth.close();
  }
}

async function listen(options: ServeWebModuleOptions) {
  const app = await serveWebModule(options);
  const stop = () => {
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
}

function serverScope({ grants, limits = {}, onDetachedFailure }: Authority) {
  assertHttpLimits(limits);
  return { grants, onDetachedFailure, limits };
}
