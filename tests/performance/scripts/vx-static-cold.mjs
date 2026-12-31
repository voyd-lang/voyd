// One fresh V8 isolate per observation. Keep tsx, imports and file I/O
// outside compileMs and firstMs. The parent checks every output.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { vxRenderer } from "@voyd-lang/sdk/grants";
import { runWasm } from "@voyd-lang/sdk/js-host";

const [path, mode, size] = process.argv.slice(2);
const bytes = readFileSync(path);
const grants = mode === "vx" ? [vxRenderer()] : [];
const initialRssKiB = process.resourceUsage().maxRSS;
const start = performance.now();
const wasm = await WebAssembly.compile(bytes);
const compiled = performance.now();
const html = await runWasm({
  wasm,
  entryName: "main",
  args: [Number(size)],
  grants,
});
const end = performance.now();
const peakRssKiB = process.resourceUsage().maxRSS;
console.log(
  JSON.stringify({
    compileMs: compiled - start,
    firstMs: end - compiled,
    totalMs: end - start,
    initialRssKiB,
    peakRssKiB,
    sha256: createHash("sha256").update(html).digest("hex"),
  }),
);
