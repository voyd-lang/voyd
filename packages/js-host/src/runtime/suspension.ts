import { subscribe, checkCancelled } from "./cancellation.js";
import { CancelledRunError } from "./errors.js";
import type { Cancellation } from "./cancellation.js";

type WaitContext = { readonly cancellation: Cancellation };

/** Synchronous values pass straight through the caller. When a host returns
 * a promise, detach both settlement paths on cancellation so even a promise
 * that never settles cannot retain its request or the Wasm instance. */
export function waitFor<T>(ctx: WaitContext, result: Promise<T>): Promise<T>;
export function waitFor(
  ctx: WaitContext,
  result: unknown,
): Promise<unknown> | undefined;
export function waitFor<T>(ctx: WaitContext, result: unknown) {
  if (!candidate(result)) return;
  const { cancellation } = ctx;
  const pending = Promise.withResolvers<T>();
  const link = connect(result, pending);
  if (!link) return;
  const remove = subscribe(cancellation, () => {
    link.detach();
    pending.reject(new CancelledRunError(cancellation.reason));
  });
  const release = () => {
    link.detach();
    remove?.();
  };
  // A resolved promise may still have a queued delivery. Cancellation wins
  // until that delivery runs, even when rejecting pending is already a no-op.
  return pending.promise.then(
    (value) => {
      release();
      checkCancelled(cancellation);
      return value;
    },
    (error) => {
      release();
      throw error;
    },
  );
}

/** A sync adapter cannot return a promise. Observe a potential rejection
 * without keeping a task alive, even if the adapter never settles. */
export function discardPromise(value: unknown) {
  return candidate(value) && connect(value) !== undefined;
}

const candidate = (value: unknown) =>
  typeof value === "object" && value !== null && "then" in value;

// These callbacks capture only a mutable link, never a task, context or scope.
function connect<T>(result: unknown, target?: PromiseWithResolvers<T>) {
  // The intrinsic checks the Promise internal slot across realms. Never
  // invoke a DTO's own "then" or trust its Symbol.toStringTag.
  try {
    void Promise.prototype.then.call(
      result,
      (value: T) => target?.resolve(value),
      (error: unknown) => target?.reject(error),
    );
  } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
  return {
    detach() {
      target = undefined;
    },
  };
}
