/** Runtime bridge for the SDK. The owner handles host promises and enforces
 * the same one-shot token checks without retaining guest execution state. */
import { waitFor } from "./runtime/suspension.js";

export { Control as HostControl } from "./runtime/host-call.js";
export { discardPromise } from "./runtime/suspension.js";

export const waitForHost = (signal: AbortSignal, result: unknown) =>
  waitFor({ cancellation: signal }, result) ?? result;
