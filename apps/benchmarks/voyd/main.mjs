import { createSdk } from "@voyd-lang/sdk";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [mode, width, height, frames, directory] = process.argv.slice(2);
const sdk = createSdk();
const options = {
  entryPath: join(import.meta.dirname, mode + ".voyd"),
  optimize: true,
};

if (mode === "server") {
  const server = await sdk.serveWebApp({
    ...options,
    port: 0,
    onRequestError: console.error,
  });
  if (!server.success) throw new Error(JSON.stringify(server.diagnostics));
  console.log("READY", server.port);
  await server.closed;
} else {
  const result = await sdk.compile(options);
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const module = new WebAssembly.Module(result.wasm);
  if (WebAssembly.Module.imports(module).length)
    throw new Error("Expected a self-contained renderer");
  const { render, $byteLen, $byte } = new WebAssembly.Instance(module).exports;
  for (let i = 0; i < Number(frames); i++) {
    const start = performance.now();
    const pixels = render(Number(width), Number(height), i % 2);
    const elapsed = performance.now() - start;
    // Export and disk I/O happen after timing, as in the native runners.
    const rgb = Buffer.alloc($byteLen(pixels));
    for (let j = 0; j < rgb.length; j++) rgb[j] = $byte(pixels, j);
    writeFileSync(join(directory, i + ".rgb"), rgb);
    console.log(elapsed);
  }
}
