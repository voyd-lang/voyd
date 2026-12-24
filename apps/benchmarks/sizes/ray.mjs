import { readFileSync } from "node:fs";
import { measureFrames } from "../runner/node-ray.mjs";

export function ray() {
  const wasm = readFileSync(new URL("./app.wasm", import.meta.url));
  const module = new WebAssembly.Module(wasm);
  const { render, $byteLen, $byte } = new WebAssembly.Instance(module).exports;
  measureFrames(render, (pixels) =>
    Uint8Array.from({ length: $byteLen(pixels) }, (_, i) => $byte(pixels, i)),
  );
}
