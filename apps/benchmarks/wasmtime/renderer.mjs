import { writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { measureFrames } from "../runner/node-ray.mjs";
import { dir, readModule } from "./build.mjs";

const [name] = process.argv.splice(2, 1);
const folder = isAbsolute(name) ? dirname(name) : dir;
const start = performance.now();
const voyd = new WebAssembly.Instance(readModule(basename(name), folder))
  .exports;
const w = new WebAssembly.Instance(readModule("ray-bridge", folder), { voyd })
  .exports;
const setupMs = performance.now() - start;
measureFrames(w.render, () => new Uint8Array(w.memory.buffer, 0, w.copy()));
if (isAbsolute(name))
  writeFileSync(
    join(folder, "ray-v8.json"),
    JSON.stringify({ setupMs, peakKiB: process.resourceUsage().maxRSS }),
  );
