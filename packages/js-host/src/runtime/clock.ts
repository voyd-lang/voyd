import { CancelledRunError } from "./errors.js";

export type Clock = {
  scheduleTask?(task: () => void, signal?: AbortSignal): void;
  sleepMillis(ms: number, signal?: AbortSignal): Promise<void>;
  monotonicNowMillis?(): bigint;
  systemNowMillis?(): bigint;
};

/** Opt-in host grant. Sleeping never creates a Voyd child task. */
export const systemClock: Clock = {
  monotonicNowMillis: () => BigInt(Math.floor(performance.now())),
  systemNowMillis: () => BigInt(Date.now()),
  sleepMillis: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) throw new CancelledRunError(signal.reason);
      if (!Number.isSafeInteger(ms) || ms < 0)
        throw new RangeError("Invalid sleep duration");
      const deadline = performance.now() + ms;
      const finished = () => {
        const remaining = deadline - performance.now();
        if (remaining > 0) {
          timer = setTimeout(finished, Math.min(remaining, 0x7fffffff));
          return;
        }
        signal?.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        clearTimeout(timer);
        reject(new CancelledRunError(signal?.reason));
      };
      let timer = setTimeout(finished, Math.min(ms, 0x7fffffff));
      signal?.addEventListener("abort", cancel, { once: true });
    }),
};
