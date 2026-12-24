import { readFileSync } from "node:fs";

export default new WebAssembly.Module(
  readFileSync(new URL("./renderer.wasm", import.meta.url)),
);
