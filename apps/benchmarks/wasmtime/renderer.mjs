import { measureFrames } from "../runner/node-ray.mjs";
import { readModule } from "./build.mjs";
const [name] = process.argv.splice(2, 1);
const voyd = new WebAssembly.Instance(readModule(name)).exports;
const w = new WebAssembly.Instance(readModule("ray-bridge"), { voyd }).exports;
measureFrames(w.render, () => new Uint8Array(w.memory.buffer, 0, w.copy()));
