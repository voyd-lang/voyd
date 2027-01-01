import { hydrateVxProgram, pageRequests } from "@voyd-lang/vx-dom/browser";
import { Pages } from "./generated/pages.ts";
import url from "./generated/app.wasm?url";

async function start() {
  const app = hydrateVxProgram({
    container: document.querySelector("#app"),
    program: await WebAssembly.compileStreaming(fetch(url)),
    version: 1,
    seed: document.querySelector("#vx-seed").textContent,
    services: ["routing", "api.read", "api.write", "time.sleep"],
    api: { cache: "no-store", writeHeaders: { "X-Voyd-CSRF": "1" } },
    grants: [pageRequests(Pages.fetch)],
  });
  if (import.meta.hot) import.meta.hot.dispose(() => app.dispose());
  await app.outcome;
}

// Keep the initial HTML and native links usable if hydration fails.
start().catch(console.error);
