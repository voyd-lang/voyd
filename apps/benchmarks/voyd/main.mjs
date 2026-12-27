import { benchmarkSdk, voydTargets } from "../runner/compiler.mjs";
import { join } from "node:path";
import { measureFrames } from "../runner/node-ray.mjs";

const args = process.argv.slice(2);
const sdk = await benchmarkSdk(
  voydTargets.includes(args[0]) ? args.shift() : "voyd",
);
const mode = args.shift();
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
  measureFrames(
    render,
    (pixels) => {
      const rgb = Buffer.alloc($byteLen(pixels));
      for (let j = 0; j < rgb.length; j++) rgb[j] = $byte(pixels, j);
      return rgb;
    },
    args,
  );
}
