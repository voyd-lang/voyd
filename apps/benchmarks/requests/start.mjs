import { once } from "node:events";
import { customers } from "./customers.mjs";

export async function startNode(serve, settings) {
  const source = await accounts(settings);
  const server = serve(source);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  console.log("READY", server.address().port);
}

export async function startVoyd(serve, settings) {
  const source = await accounts(settings);
  const app = await serve({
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
  console.log("READY", app.port);
}

async function accounts(settings) {
  const source = await customers(JSON.parse(settings));
  process.on("message", () => process.send(source.reads));
  return source;
}
