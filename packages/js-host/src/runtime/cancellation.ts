import type { RequestLifetime, RequestScope } from "../request-scope.js";
import { CancelledRunError } from "./errors.js";

export type Cancellation = AbortSignal | RequestCancellation;

export function checkCancelled(token: Cancellation) {
  if (token.aborted) throw new CancelledRunError(token.reason);
}

export function checkRequest({ lifetime, grants }: RequestScope) {
  if (lifetime.aborted) checkCancelled(lifetime.signal);
  if (grants.signal) checkCancelled(grants.signal);
}

export const signalFor = (token: Cancellation) =>
  token instanceof RequestCancellation ? token.signal : token;

/** A request root and its group have one cancellation boundary. The host
 * never exposes a handle that can independently cancel just that root.
 * Children still own their own controllers and inherit the parent's signal. */
export class RequestCancellation {
  #signal?: AbortSignal;
  constructor(
    readonly lifetime: RequestLifetime,
    readonly owner: AbortSignal,
    grant?: AbortSignal,
  ) {
    // A separately revocable grant can race both the client and the owner.
    // Preserve the first reason even if a retained control is read much later.
    if (grant)
      this.#signal = AbortSignal.any([this.owner, grant, lifetime.signal]);
  }

  get aborted() {
    return (
      this.#signal?.aborted ?? (this.lifetime.aborted || this.owner.aborted)
    );
  }
  subscribe(cancel: () => void) {
    if (this.#signal) {
      const waiting = listeners(this.#signal);
      waiting.add(cancel);
      return () => waiting.delete(cancel);
    }
    const server = listeners(this.lifetime.server);
    const owner = listeners(this.owner);
    server.add(cancel);
    owner.add(cancel);
    const remove = this.lifetime.onClose(cancel);
    return () => {
      remove();
      server.delete(cancel);
      owner.delete(cancel);
    };
  }

  get reason() {
    return this.signal.reason;
  }
  get signal() {
    return (this.#signal ??= AbortSignal.any([
      this.lifetime.signal,
      this.owner,
    ]));
  }
}

export function subscribe(
  token: Cancellation,
  cancel: () => void,
): (() => void) | undefined {
  if (token.aborted) {
    cancel();
    return;
  }
  if (token instanceof RequestCancellation) return token.subscribe(cancel);
  token.addEventListener("abort", cancel, { once: true });
  return () => token.removeEventListener("abort", cancel);
}

// The shared server and grant signals outlive many concurrent requests.
// Listen once per signal and retain callbacks only while actively waiting.
// A private dependent signal also isolates delivery from other listeners.
const shared = new WeakMap<
  AbortSignal,
  { guard: AbortSignal; waiting: Set<() => void> }
>();
function listeners(signal: AbortSignal) {
  const existing = shared.get(signal);
  if (existing) return existing.waiting;
  const waiting = new Set<() => void>();
  const guard = AbortSignal.any([signal]);
  shared.set(signal, { guard, waiting });
  guard.addEventListener(
    "abort",
    () => {
      waiting.forEach((cancel) => cancel());
      waiting.clear();
    },
    { once: true },
  );
  return waiting;
}
