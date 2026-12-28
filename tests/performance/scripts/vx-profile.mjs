import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { createWorkload } from "./vx-workload.mjs";

// Keep the profiler in its own process, free of previous adapter runs.
const { win, container, managed } = await createWorkload();
try {
  const report = await profileReversals(process.argv[2]);
  console.log(JSON.stringify({ node: process.version, ...report }, null, 2));
} finally {
  await win.happyDOM.close();
}

// Capture only whole reversals, including the event and both Wasm resumes.
async function profileReversals(output) {
  const app = managed(1000);
  const session = new Session();
  const updates = 200;
  try {
    await app.idle();
    const first = container.querySelector("button");
    async function reverse() {
      first.click();
      await app.idle();
    }
    for (let i = 0; i < 20; i++) await reverse();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 150 });
    await session.post("Profiler.start");
    const times = [];
    for (let i = 0; i < updates; i++) {
      const start = performance.now();
      await reverse();
      times.push(performance.now() - start);
    }
    const { profile } = await session.post("Profiler.stop");
    assert.equal(container.querySelector("button"), first);
    assert.equal(app.stats().listeners, 1000);
    assert.equal(app.stats().retainedFrames, 1);
    if (output) await writeFile(output, JSON.stringify(profile));
    times.sort((a, b) => a - b);
    const ms = (p) => Number(times[Math.ceil(p * updates) - 1].toFixed(2));
    const sampledUpdateMs = { p50: ms(0.5), p95: ms(0.95), max: ms(1) };
    return { output, updates, sampledUpdateMs, ...sampleShares(profile.nodes) };
  } finally {
    session.disconnect();
    await app.dispose();
  }
}

// A hit belongs to the innermost recognized phase. Calls back into Wasm
// under the bridge are part of lifting the host arguments.
function sampleShares(nodes) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const hits = new Map();
  let samples = 0;
  function visit(node, parent) {
    const phase = classify(node.callFrame) ?? parent;
    const count = node.hitCount ?? 0;
    samples += count;
    hits.set(phase, (hits.get(phase) ?? 0) + count);
    for (const id of node.children ?? []) visit(byId.get(id), phase);
  }
  visit(nodes[0], "other");
  assert(samples > 0);
  const percent = Object.fromEntries(
    [...hits].map(([key, count]) => [
      key,
      Number(((100 * count) / samples).toFixed(1)),
    ]),
  );
  return { samples, percent };
}

function classify({ functionName: name, url }) {
  if (name === "(garbage collector)") return "gc";
  if (/std::vx::wire::(presentation|encode|flatten)/.test(name))
    return "encodeFrame";
  if (name === "resume" && url.endsWith("/runtime/requests.ts")) return "guest";
  if (
    (name === "argumentsFor" && url.endsWith("/runtime/host-call.ts")) ||
    (name === "projectArguments" && url.endsWith("/runtime/bridge.ts"))
  )
    return "convertArguments";
  if (name === "complete" && url.endsWith("/runtime/host-call.ts"))
    return "convertReply";
  if (name === "readArgs" && url.endsWith("/runtime/bridge.ts"))
    return "unpack";
  if (name === "decodePresentation") return "decodeFrame";
  if (name === "normalizeRenderFrame") return "normalize";
  if (name === "reconcile" && url.endsWith("/vx-dom/src/dom.ts")) return "dom";
}
