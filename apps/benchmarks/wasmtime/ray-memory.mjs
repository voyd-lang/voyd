// Separate diagnostic. The heap counters and file IO never participate in
// the main frame timings, which use renderer.mjs or the language driver.
import { getHeapStatistics } from "node:v8";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { measureFrames } from "../runner/node-ray.mjs";
import { render } from "../javascript/ray.mjs";
import { dir, readModule } from "./build.mjs";
const [mode] = process.argv.splice(2, 1);
function guest() {
  const voyd = new WebAssembly.Instance(readModule(mode)).exports;
  return new WebAssembly.Instance(readModule("ray-bridge"), { voyd }).exports;
}
const w = mode === "javascript" ? undefined : guest();
const run = w?.render ?? render;
const bytes = [];
measureFrames(
  (width, height, phase) => {
    const before = getHeapStatistics().total_allocated_bytes;
    const pixels = run(width, height, phase);
    bytes.push(getHeapStatistics().total_allocated_bytes - before);
    return pixels;
  },
  w ? () => new Uint8Array(w.memory.buffer, 0, w.copy()) : undefined,
);
writeFileSync(join(dir, mode + "-memory.json"), JSON.stringify(bytes));
