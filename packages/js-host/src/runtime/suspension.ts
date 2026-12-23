import { CancelledRunError } from "./errors.js";
import type { Invocation } from "./machine.js";

/** Detach both settlement paths on cancellation. The foreign promise may never
 * settle, so neither of its callbacks may retain the suspended Wasm stack. */
export function waitFor<T>(ctx: Invocation, result: Promise<T>): Promise<T> {
  const { signal } = ctx;
  const { stats } = ctx.scope.task.group;
  const pending = Promise.withResolvers<T>();
  const link = connect(result, pending);
  stats.pendingContinuations++;
  const release = () => {
    link.detach();
    signal.removeEventListener("abort", cancel);
    stats.pendingContinuations--;
  };
  const cancel = () => {
    link.detach();
    pending.reject(new CancelledRunError(signal.reason));
  };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  // A resolved promise may still have a queued delivery. Cancellation wins
  // until that delivery runs, even when rejecting pending is already a no-op.
  return pending.promise.then(
    (value) => {
      release();
      if (signal.aborted) throw new CancelledRunError(signal.reason);
      return value;
    },
    (error) => {
      release();
      throw error;
    },
  );
}

// These callbacks capture only a mutable link, never a task, context or scope.
function connect<T>(
  result: Promise<T>,
  target: PromiseWithResolvers<T> | undefined,
) {
  void result.then(
    (value) => target?.resolve(value),
    (error) => target?.reject(error),
  );
  return {
    detach() {
      target = undefined;
    },
  };
}
