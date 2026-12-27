import type { Clock } from "./clock.js";
import { CancelledRunError } from "./errors.js";

export type DeterministicRuntimeOptions = {
  startMonotonicMs?: number;
  startSystemMs?: number;
  maxDrainTurns?: number;
};

export type DeterministicRuntime = Required<Clock> & {
  advanceBy(ms: number): Promise<void>;
  advanceTo(monotonicMs: number): Promise<void>;
  runUntilIdle(): Promise<void>;
  nowMonotonicMs(): number;
  pendingTaskCount(): number;
  pendingTimerCount(): number;
};

type Timer = { due: number; wake(): void };

/** An explicitly advanced, FIFO clock. Drain promise reactions before moving to
 * the next deadline, so a resumed task may schedule its next sleep in time. */
export function createDeterministicRuntime({
  startMonotonicMs = 0,
  startSystemMs = 0,
  maxDrainTurns = 10_000,
}: DeterministicRuntimeOptions = {}): DeterministicRuntime {
  if (
    !Number.isSafeInteger(startMonotonicMs) ||
    !Number.isSafeInteger(startSystemMs)
  )
    throw new RangeError("Clock deadlines require whole milliseconds");
  if (!Number.isSafeInteger(maxDrainTurns) || maxDrainTurns < 1)
    throw new RangeError("Expected a positive drain limit");
  let now = startMonotonicMs;
  const queue = new Set<Timer>();
  const ready = new Set<() => void>();

  const sleepMillis = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (
        !Number.isSafeInteger(ms) ||
        !Number.isSafeInteger(now + ms) ||
        ms < 0
      )
        throw new RangeError("Invalid sleep duration");
      const timer: Timer = {
        due: now + ms,
        wake() {
          signal?.removeEventListener("abort", cancel);
          resolve();
        },
      };
      const cancel = () => {
        queue.delete(timer);
        reject(new CancelledRunError(signal?.reason));
      };
      if (signal?.aborted) throw new CancelledRunError(signal.reason);
      queue.add(timer);
      signal?.addEventListener("abort", cancel, { once: true });
    });

  const advanceTo = async (target: number) => {
    if (!Number.isSafeInteger(target) || target < now) {
      throw new RangeError(
        "The deterministic clock only advances by whole milliseconds",
      );
    }
    for (let turn = 0; turn < maxDrainTurns; turn++) {
      // Allow the entire queue of promise reactions, including nested Wasm
      // callbacks, to finish. The host event loop cannot advance this clock.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (ready.size) {
        for (const callback of [...ready]) {
          if (ready.delete(callback)) callback();
        }
        continue;
      }
      let due = Infinity;
      for (const timer of queue) due = Math.min(timer.due, due);
      if (due > target) {
        now = target;
        return;
      }
      now = due;
      for (const timer of queue) {
        if (timer.due !== due) continue;
        queue.delete(timer);
        timer.wake();
      }
    }
    throw new Error("Exceeded deterministic clock drain limit");
  };

  return {
    sleepMillis,
    scheduleTask: (task, signal) => {
      if (signal?.aborted) return;
      const callback = () => {
        signal?.removeEventListener("abort", cancel);
        task();
      };
      const cancel = () => ready.delete(callback);
      ready.add(callback);
      signal?.addEventListener("abort", cancel, { once: true });
    },
    monotonicNowMillis: () => BigInt(now),
    systemNowMillis: () =>
      BigInt(startSystemMs) + BigInt(now - startMonotonicMs),
    advanceBy: (ms) => advanceTo(now + ms),
    advanceTo,
    runUntilIdle: () => advanceTo(now),
    nowMonotonicMs: () => now,
    pendingTimerCount: () => queue.size,
    pendingTaskCount: () => ready.size,
  };
}
