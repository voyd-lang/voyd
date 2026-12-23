import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { describe, expect, it } from "vitest";
import {
  CancelledRunError,
  createDeterministicRuntime,
  readArtifact,
  VoydPanic,
  type Artifact,
} from "../index.js";
import { Invocation, Machine } from "../runtime/machine.js";
import { taskPrimitives } from "../runtime/task-operations.js";
import { TaskGroup } from "../runtime/task.js";

describe("runtime scheduling", () => {
  it("drains equal deadlines in FIFO order and schedules nested sleeps relative to wakeup", async () => {
    const clock = createDeterministicRuntime({
      startMonotonicMs: 10,
      startSystemMs: 100,
    });
    const events: string[] = [];
    const first = clock.sleepMillis(5).then(async () => {
      events.push("first");
      await clock.sleepMillis(2);
      events.push("later");
    });
    const second = clock.sleepMillis(5).then(() => events.push("second"));
    await clock.advanceTo(17);
    await Promise.all([first, second]);
    expect(events).toEqual(["first", "second", "later"]);
    expect(clock.monotonicNowMillis()).toBe(17n);
    expect(clock.systemNowMillis()).toBe(107n);
    expect(clock.pendingTimerCount()).toBe(0);
    await expect(clock.advanceTo(16)).rejects.toThrow(/advance/);
  });

  it("removes cancelled timers, including an already cancelled request", async () => {
    const clock = createDeterministicRuntime();
    const controller = new AbortController();
    const sleep = () => clock.sleepMillis(50, controller.signal);
    const pending = sleep();
    expect(clock.pendingTimerCount()).toBe(1);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(CancelledRunError);
    await expect(sleep()).rejects.toBeInstanceOf(CancelledRunError);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("removes cancelled yields before a scheduler turn, even during a drain", async () => {
    const clock = createDeterministicRuntime();
    const controller = new AbortController();
    const calls: number[] = [];
    clock.scheduleTask(() => {
      calls.push(1);
      controller.abort();
    });
    clock.scheduleTask(() => calls.push(2), controller.signal);
    expect(clock.pendingTaskCount()).toBe(2);
    await clock.runUntilIdle();
    clock.scheduleTask(() => calls.push(3), controller.signal);
    expect(clock.pendingTaskCount()).toBe(0);
    expect(calls).toEqual([1]);
  });
});

describe("host isolation", () => {
  const artifact: Artifact = {
    strings: [""],
    sites: [],
    exports: {},
    functions: {},
    types: {},
    tests: [],
    instrument: false,
  };

  it("rejects raw modules missing Voyd metadata", () => {
    const module = new WebAssembly.Module(
      Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
    );
    expect(() => readArtifact(module)).toThrow(/metadata/);
  });

  it("rejects malformed metadata before creating a host instance", () => {
    const encoder = new TextEncoder();
    const name = encoder.encode(ABI_SECTION);
    const module = (text: string) => {
      const body = [name.length, ...name, ...encoder.encode(text)];
      // Each fixture's custom section fits in a one-byte unsigned LEB.
      return new WebAssembly.Module(
        Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 0, body.length, ...body),
      );
    };
    for (const text of [
      "{",
      JSON.stringify({ ...artifact, strings: [] }),
      JSON.stringify({ ...artifact, sites: [{}] }),
    ]) {
      const malformed = module(text);
      expect(() => readArtifact(malformed)).toThrow(WebAssembly.LinkError);
    }
    expect(readArtifact(module(JSON.stringify(artifact)))).toEqual(artifact);
  });

  it("prevents a host extension from passing task handles between independent runs", async () => {
    const site = {
      op: "task_await",
      span: { file: "task.voyd", start: 1, end: 2 },
      inputs: [],
      type: "bool",
    };
    const first = new TaskGroup({});
    const second = new TaskGroup({});
    await first.run(async (task) => {
      const handle = task.child(() => 42);
      await second.run((other) => {
        const ctx = new Invocation(new Machine(artifact), {
          task: other,
          grants: {},
          sync: false,
        });
        for (const use of [
          taskPrimitives.task_cancel,
          taskPrimitives.task_await,
        ]) {
          const attempt = () => use(ctx, site, [handle]);
          expect(attempt).toThrow(VoydPanic);
          expect(attempt).toThrow(/another run/);
        }
      });
      expect(await handle.observe()).toEqual({ kind: "ok", value: 42 });
    });
  });
});
