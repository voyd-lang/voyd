import { readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { run } from "./compiler.mjs";

const [target, wasmPath] = process.argv.slice(2);
const { sources, schedule, cpu } = JSON.parse(readFileSync(0, "utf8"));
let setupMs = null;
let invoke = (index, stage) => run(sources[index], stage);
if (target === "v8") {
  const bytes = readFileSync(wasmPath);
  const start = performance.now();
  const module = new WebAssembly.Module(bytes);
  const w = new WebAssembly.Instance(module).exports;
  setupMs = performance.now() - start;

  // Transfer once via the public text ABI. A fresh SDK run per sample
  // would also measure instance creation and host string conversion.
  const [section] = WebAssembly.Module.customSections(module, ABI_SECTION);
  const type = JSON.parse(new TextDecoder().decode(section)).strings.indexOf(
    "String",
  );
  if (type < 0) throw Error("Missing String type");
  for (const source of sources) {
    const text = Buffer.from(source);
    const buffer = w.$bytes(text.length);
    for (let i = 0; i < text.length; i++) w.$storeByte(buffer, i, text[i]);
    w.load(w.$text(type, buffer, 0, text.length));
  }
  invoke = w.run;
} else if (target !== "javascript") throw Error(target);

const samples = [];
for (const [index, stage] of schedule) {
  const start = performance.now();
  const value = invoke(index, stage);
  samples.push([performance.now() - start, value]);
}

// Run in a separate process from the uninstrumented measurements.
let profile;
if (cpu) {
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 200 });
  await session.post("Profiler.start");
  const until = performance.now() + cpu.durationMs;
  let calls = 0;
  while (performance.now() < until) {
    const index = calls++ % sources.length;
    if (invoke(index, 4) !== cpu.expected[index])
      throw Error("Profile mismatch");
  }
  const { profile: raw } = await session.post("Profiler.stop");
  session.disconnect();
  writeFileSync(cpu.file, JSON.stringify(raw));
  const hits = new Map();
  for (const { callFrame, hitCount } of raw.nodes) {
    const name = callFrame.functionName || "(anonymous)";
    hits.set(name, (hits.get(name) ?? 0) + hitCount);
  }
  profile = {
    calls,
    // The inspector timeline can contain extra entries between CPU hits.
    samples: [...hits.values()].reduce((sum, count) => sum + count, 0),
    timelineEntries: raw.samples.length,
    hits: Object.fromEntries(
      [...hits].filter(([, n]) => n).sort((a, b) => b[1] - a[1]),
    ),
  };
}
console.log(JSON.stringify({ samples, setupMs, profile }));
