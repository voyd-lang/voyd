import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { customers } from "./customers.mjs";

const [language, settings] = process.argv.slice(2);
const source = await customers(JSON.parse(settings));
const port = language === "javascript" ? await nodeApp() : await voydApp();
process.on("message", () => process.send(source.reads));
console.log("READY", port);

async function nodeApp() {
  const { serve } = await import("../javascript/requests.mjs");
  const server = serve(source);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function voydApp() {
  const { createSdk } = await import("@voyd-lang/sdk");
  const app = await createSdk().serveWebApp({
    entryPath: fileURLToPath(new URL("../voyd/requests.voyd", import.meta.url)),
    optimize: true,
    port: 0,
    onRequestError: console.error,
    request: {
      handlers: {
        "bench.customer.memory": (control, id) =>
          control.tail(source.memory(id)),
        "bench.customer.file": async (control, id) =>
          control.tail(await source.file(id)),
        "bench.customer.remote": async (control, id) =>
          control.tail(await source.remote(id)),
      },
    },
  });
  if (!app.success) throw Error(JSON.stringify(app.diagnostics));
  await app.ready;
  return app.port;
}
