import { getHeapStatistics } from "node:v8";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dir } from "./build.mjs";

const [name, arg, count, batches] = process.argv.slice(2);
const body = name === "cart" || name === "json";
const input = readFileSync(join(dir, body ? "requests.wasm" : "kernels.wasm"));
const adapter = readFileSync(
  join(dir, body ? "server-bridge.wasm" : "engine-bridge.wasm"),
);
console.log(
  JSON.stringify(
    v8(name, {
      n: Number(arg),
      count: Number(count),
      batches: Number(batches),
    }),
  ),
);

function v8(name, { n, count, batches }) {
  const start = performance.now();
  const app = new WebAssembly.Module(input);
  const bridge = new WebAssembly.Module(adapter);
  const compileMs = performance.now() - start;
  const init = performance.now();
  const w = new WebAssembly.Instance(app).exports;
  const helper = new WebAssembly.Instance(bridge, { voyd: w }).exports;
  if (body) helper.init(1);
  const initMs = performance.now() - init;
  const exec = body
    ? replay(name, helper)
    : name === "local"
      ? helper.local
      : name === "foreign"
        ? helper.start
        : w[name];
  const next = helper.next;
  const ns = [],
    sums = [];
  const initial = getHeapStatistics().total_allocated_bytes;
  for (let b = 0; b < batches; b++) {
    let sum = 0;
    const t = performance.now();
    for (let i = 0; i < count; i++) {
      const arg = n + (i % 2);
      let value = exec(arg);
      if (name === "foreign") {
        for (let index = 0; index < arg; index++) {
          if (value !== index) throw Error("wrong effect argument");
          value = next(value + 1);
        }
        value = -1 - value;
      }
      sum += value;
    }
    ns.push(((performance.now() - t) * 1e6) / count);
    sums.push(sum);
  }
  return {
    ns,
    sums,
    compileMs,
    initMs,
    allocated: getHeapStatistics().total_allocated_bytes - initial,
    peakKiB: process.resourceUsage().maxRSS,
  };
}

function replay(name, w) {
  const samples = JSON.parse(readFileSync(join(dir, name + ".json"))).map(
    (pair) => pair.map((s) => Buffer.from(s)),
  );
  const view = Buffer.from(w.memory.buffer);
  const route = name === "cart" ? 5 : 4;
  return (i) => {
    const [payload, expected] = samples[i];
    view.set(payload, 4096);
    const status = w.start(1, route, payload.length, 0, -1);
    const size = view.readUInt32LE(32);
    const result = Buffer.from(view.subarray(128, 128 + size));
    if (status !== 200 || !result.equals(expected))
      throw Error("wrong JSON result");
    return size;
  };
}
