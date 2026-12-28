import assert from "node:assert/strict";
import { createSdk, grant } from "@voyd-lang/sdk";
import {
  createVoydVxAppRuntime,
  mountVxApp,
  mountVxProgram,
} from "@voyd-lang/vx-dom/browser";
import { Window } from "happy-dom";

// Exercise the same view and update in both modes. The large view moves every
// keyed control and keeps its listener. Compilation is outside all timings.
const source = `
use std::task::TaskRuntime
use std::vx::all
use std::vx::app::{ run, Ui }

pub fn update(count: i32, message: i32) -> i32 = -count

pub fn view(count: i32) -> Html<i32>
  let size = if count < 0 then: -count else: count
  var rows = Array<Html<i32>>()
  for index in 0..<size:
    let i = if count < 0 then: size - 1 - index else: index
    rows.push(<button key={"\${i}"} on_click={i}>Row {i}</button>)
  <div>{fragment(rows)}</div>

pub fn main(count: i32): (Ui, TaskRuntime) -> void
  run(init: () => count, update: update, view: view)
`;

const program = await createSdk().compile({ source, optimize: true });
assert(program.success, JSON.stringify(program.diagnostics));
const win = new Window({ url: "https://vx.test/" });
const container = win.document.body;
const results = [];
const managed = (size) => mountVxProgram({ program, container, args: [size] });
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
