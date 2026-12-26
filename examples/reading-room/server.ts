import type { VoydSdk } from "@voyd-lang/sdk";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { build } from "vite";
import { join } from "node:path";

// Vite's build sets NODE_ENV when it is absent. Read the requested package
// mode once so subsequent servers in the same process use identical inputs.
const packageMode =
  process.env.NODE_ENV === "production" ? "production" : "voyd-source";

/** Bundle only the browser code. The SDK compiles and runs the Voyd application. */
export async function serveReadingRoom(
  options: { port?: number; optimize?: boolean } = {},
  sdk?: Pick<VoydSdk<unknown>, "serveWebApp">,
) {
  const root = import.meta.dirname;
  const bundle = await build({
    root,
    configFile: false,
    logLevel: "error",
    resolve: { conditions: ["browser", packageMode] },
    build: {
      write: false,
      target: "esnext",
      lib: { entry: join(root, "client.ts"), formats: ["es"] },
    },
  });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!("output" in output)) throw new Error("Expected a browser bundle");
  const client = output.output.find(
    (file) => file.type === "chunk" && file.isEntry,
  );
  if (client?.type !== "chunk") throw new Error("Missing browser entry");

  const compiler = sdk ?? (await loadSelfHostedCompiler());
  const server = await compiler.serveWebApp({
    ...options,
    entryPath: join(root, "src/main.voyd"),
    client: client.code,
    exposeOpenApi: true,
    onRequestError: (error, { method, path }) =>
      console.error(method, path, error),
  });
  if (!server.success)
    throw new Error(JSON.stringify(server.diagnostics, null, 2));
  return server;
}

if (process.argv[1] === import.meta.filename) {
  const server = await serveReadingRoom();
  console.log(`Reading Room is available at ${server.url}`);
  process.once("SIGINT", () => void server.close());
  await server.closed;
}
