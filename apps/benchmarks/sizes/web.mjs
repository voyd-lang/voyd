import { readFileSync } from "node:fs";
import { serveWebModule } from "@voyd-lang/sdk/web";
import { startVoyd } from "../requests/start.mjs";

const wasm = readFileSync(new URL("./app.wasm", import.meta.url));
function serve(options) {
  return serveWebModule({ ...options, wasm });
}

export async function server() {
  const app = await serve({ port: 0, onRequestError: console.error });
  console.log("READY", app.port);
  await app.closed;
}

export function requests() {
  return startVoyd(serve, process.argv[2]);
}
