import { writeFileSync } from "node:fs";
import { join } from "node:path";

// Both Node targets time exactly one render call per frame. Reading bytes
// out of a WasmGC result and writing files are outside the timed interval.
export function measureFrames(render, readPixels = (pixels) => pixels) {
  const [width, height, frames] = process.argv.slice(3, 6).map(Number);
  const directory = process.argv[6];
  for (let i = 0; i < frames; i++) {
    const start = performance.now();
    const pixels = render(width, height, i % 2);
    const elapsed = performance.now() - start;
    writeFileSync(join(directory, i + ".rgb"), readPixels(pixels));
    console.log(elapsed);
  }
}
