import { readFileSync } from "node:fs";
import { serveWebModule } from "@voyd-lang/sdk/web";
import { startVoyd } from "../requests/start.mjs";

const [settings, path] = process.argv.slice(2);
const wasm = readFileSync(path);
await startVoyd((options) => serveWebModule({ ...options, wasm }), settings);
