import assert from "node:assert/strict";
import { grant } from "@voyd-lang/sdk";
import { createVoydVxAppRuntime, mountVxApp } from "@voyd-lang/vx-dom/browser";
import { createWorkload } from "./vx-workload.mjs";

const { program, win, container, managed } = await createWorkload();
const results = [];
const portable = (size) =>
  mountVxApp({
    container,
    app: createVoydVxAppRuntime({ host: program, initialModel: size }),
  });
try {
  for (const size of [1, 1000]) {
    for (const mount of [managed, portable]) {
      const initial = [];
      const update = [];
      for (let sample = 0; sample < 12; sample++) {
        const start = performance.now();
        const app = await mount(size);
        await app.idle();
        if (sample >= 2) initial.push(performance.now() - start);
        const first = container.querySelector("button");
        assert.equal(first.textContent, "Row 0");
        for (let index = 0; index < 4; index++) {
          const start = performance.now();
          first.click();
          await app.idle();
          if (sample >= 2) update.push(performance.now() - start);
          const parent = container.firstElementChild;
          assert.equal(
            index % 2 ? parent.firstElementChild : parent.lastElementChild,
            first,
          );
        }
        if (mount === managed) {
          assert.equal(app.stats().retainedFrames, 1);
          assert.equal(app.stats().listeners, size);
        }
        await app.dispose();
        assert(!container.firstChild);
      }
      results.push({
        mode: mount.name,
        size,
        firstMs: distribution(initial),
        updateMs: distribution(update),
        jsonBytes: await payloadSize({ mount, size }),
      });
    }
  }
  for (let cycle = 0; cycle < 100; cycle++) {
    const app = managed(1);
    await app.idle();
    await app.dispose();
    const stats = app.stats();
    for (const key of [
      "activeTasks",
      "pendingContinuations",
      "listeners",
      "subscriptions",
      "retainedFrames",
      "queued",
    ]) {
      assert.equal(stats[key], 0, key);
    }
    assert(!container.firstChild);
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        v8: process.versions.v8,
        cleanupCycles: 100,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await win.happyDOM.close();
}

function distribution(samples) {
  samples.sort((a, b) => a - b);
  const percentile = (p) =>
    Number(samples[Math.ceil(samples.length * p) - 1].toFixed(2));
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

// JSON is a reproducible size proxy for the first presentation, not the
// binary ABI size. Collect outside the timed runs to avoid skewing latency.
async function payloadSize({ mount, size }) {
  if (mount === portable) {
    const tree = await program.run({ entryName: "view", args: [size] });
    return Buffer.byteLength(JSON.stringify(tree));
  }
  let bytes = 0;
  await program.run({
    entryName: "main",
    args: [size],
    grants: [
      grant.handler("voyd.std.vx.ui.present", (control, frame) => {
        bytes = Buffer.byteLength(JSON.stringify(frame));
        return control.resume([]);
      }),
      grant.handler("voyd.std.vx.ui.receive", (control) =>
        control.resume({ event: { $variant: "Stop" }, last: true }),
      ),
    ],
  });
  return bytes;
}
