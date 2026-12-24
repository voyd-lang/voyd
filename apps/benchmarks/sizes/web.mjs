import { readFileSync } from "node:fs";
import { runManaged } from "@voyd-lang/sdk/js-host";
import { serveWebApp } from "../../../packages/sdk/dist/web.js";
import { startVoyd } from "../requests/start.mjs";

// Use the same SDK listener and request runtime with an already-built
// module. Only the compiler dependency is replaced for this footprint test.
const wasm = readFileSync(new URL("./app.wasm", import.meta.url));
function serve(options) {
  return serveWebApp(options, async () => ({
    success: true,
    runManaged: (runtime) => runManaged({ ...runtime, wasm }),
  }));
}

export async function server() {
  const app = await serve({ port: 0, onRequestError: console.error });
  console.log("READY", app.port);
  await app.closed;
}

export function requests() {
  return startVoyd(serve, process.argv[2]);
}
