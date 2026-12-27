import { writeFileSync } from "node:fs";
import { join } from "node:path";

// Both Node targets time exactly one render call per frame. Reading bytes
// out of a WasmGC result and writing files are outside the timed interval.
export function measureFrames(
  render,
  readPixels = (pixels) => pixels,
  args = process.argv.slice(3),
) {
  const [width, height, frames] = args.slice(0, 3).map(Number);
  const directory = args[3];
  for (let i = 0; i < frames; i++) {
    const start = performance.now();
    const pixels = render(width, height, i % 2);
    const elapsed = performance.now() - start;
    writeFileSync(join(directory, i + ".rgb"), readPixels(pixels));
    console.log(elapsed);
  }
}
