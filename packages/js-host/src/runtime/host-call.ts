import type { Operation } from "@voyd-lang/lib/abi.js";
import type { Site } from "../contract.js";
import { fromHost, toHost } from "../data.js";
import type { Clock } from "./clock.js";
import { UnhandledCapabilityError } from "./errors.js";
import type { Invocation } from "./machine.js";
import type { EffectControl, EffectHandler } from "./options.js";
import { waitFor } from "./suspension.js";
import {
  type Cancellation,
  checkCancelled,
  signalFor,
} from "./cancellation.js";

export function hostCall(
  ctx: Invocation,
  site: Site,
  vector: unknown,
): unknown {
  return dispatch({
    ctx,
    site,
    inputs: () => argumentsFor(ctx, site.operation!, vector),
  });
}

/** The component codec already lifted owned arguments and checks the
 * returned DTO. Retain normal handler control, cancellation and scheduling. */
export function performAdapterOperation(
  ctx: Invocation,
  site: Site,
  args: unknown[],
) {
  checkCancelled(ctx.cancellation);
  return dispatch({ ctx, site, inputs: () => args, portable: true });
}

function dispatch({
  ctx,
  site,
  inputs,
  portable = false,
}: {
  ctx: Invocation;
  site: Site;
  inputs: () => unknown[];
  portable?: boolean;
}) {
  const op = site.operation!;
  const handler = resolveHandler(ctx, site, portable);
  if (!handler)
    throw new UnhandledCapabilityError(
      `No handler granted for ${op.label} (${op.id})`,
      site.span,
      { operation: op },
    );
  const values = inputs();
  const control = new Control(op, site.span, ctx.cancellation);
  try {
    const result = handler(control, ...values);
    const pending = waitFor(ctx, result);
    if (!pending)
      return complete({ ctx, control, op, portable, response: result });
    // Close before publishing an asynchronous answer. This boundary also
    // preserves the ordering of sibling cancellation and queued resumptions.
    return pending
      .then((response) => complete({ ctx, control, op, portable, response }))
      .finally(() => control.close());
  } catch (error) {
    control.close();
    throw error;
  }
}

function argumentsFor(ctx: Invocation, op: Operation, vector: unknown) {
  const { bridge } = ctx.machine;
  const scalars = bridge.readScalarArguments(op.params, vector);
  if (scalars) return scalars;
  const args = bridge.readArgs(vector);
  return op.params.map((type, i) => toHost(ctx, type, args[i]));
}

function complete({
  ctx,
  control,
  op,
  response,
  portable,
}: {
  portable: boolean;
  ctx: Invocation;
  control: Control;
  op: Operation;
  response: unknown;
}) {
  // A token can be issued while a child is live and delivered after its
  // owner cancels it. Never end the run for that child.
  if (ctx.cancellation.aborted) {
    control.close();
    checkCancelled(ctx.cancellation);
  }
  const { ending, value } = control.take(response);
  if (ending) {
    if (!ctx.scope.end)
      throw new TypeError(
        "Only a public entry can supply a host termination result",
      );
    return ctx.scope.end(value);
  }
  return portable ? value : fromHost(ctx, op.result, value);
}

function resolveHandler(
  ctx: Invocation,
  site: Site,
  exact: boolean,
): EffectHandler | undefined {
  const op = site.operation!;
  const { handlers, handlersByLabelSuffix, clock } = ctx.scope.grants;
  if (handlers && Object.hasOwn(handlers, op.id)) return handlers[op.id];
  if (!exact && handlersByLabelSuffix) {
    const suffixes = Object.keys(handlersByLabelSuffix).filter((key) =>
      matches(op, key),
    );
    for (const suffix of suffixes) {
      const ambiguous = ctx.artifact.sites.some(
        ({ operation }) =>
          operation &&
          !operation.external &&
          operation.id !== op.id &&
          matches(operation, suffix),
      );
      if (ambiguous || suffixes.length > 1) {
        throw new TypeError(
          `Ambiguous operation label ${suffix}. Grant individual operation IDs.`,
        );
      }
      return handlersByLabelSuffix[suffix];
    }
  }
  return clock && clockOperation(clock, site);
}

const matches = (op: Operation, suffix: string) =>
  op.label === suffix || op.label.endsWith(`::${suffix}`);

function clockOperation(clock: Clock, site: Site): EffectHandler | undefined {
  const { id } = site.operation!;
  if (id === "voyd.std.time.sleep") {
    return async (control, value) => {
      const ms = Number(value);
      if (!Number.isSafeInteger(ms) || ms < 0)
        throw new RangeError("Invalid sleep duration");
      await clock.sleepMillis(ms, control.signal);
      return control.resume();
    };
  }
  if (id === "voyd.std.time.monotonic_now" && clock.monotonicNowMillis) {
    return (control) => control.resume(clock.monotonicNowMillis!());
  }
  if (id === "voyd.std.time.system_now" && clock.systemNowMillis) {
    return (control) => control.resume(clock.systemNowMillis!());
  }
}

type Response = { ending: boolean; value: unknown };

/** A response can only be consumed by the exact operation that created it. */
class Control implements EffectControl {
  #response?: Response;
  #closed = false;
  readonly #cancellation: Cancellation;
  declare readonly signal: AbortSignal;

  // Keep signal enumerable for handlers forwarding { ...control }, without
  // creating a platform signal or a fresh getter for every operation.
  static readonly #signal = {
    enumerable: true,
    configurable: true,
    get(this: Control) {
      return signalFor(this.#cancellation);
    },
  };

  constructor(
    readonly operation: Operation,
    readonly span: Site["span"],
    cancellation: Cancellation,
  ) {
    this.#cancellation = cancellation;
    Object.defineProperty(this, "signal", Control.#signal);
  }

  resume = (value?: unknown) => this.#claim(false, value);
  end = (value?: unknown) => this.#claim(true, value);
  tail = (value?: unknown) => {
    if (this.operation.mode !== "tail")
      throw new TypeError("Expected a resume continuation");
    return this.#claim(false, value);
  };

  #claim(ending: boolean, value: unknown) {
    if (this.#closed || this.#response || this.#cancellation.aborted) {
      throw new TypeError("The operation continuation is no longer active");
    }
    this.#response = Object.freeze({ ending, value });
    return this.#response;
  }

  close() {
    this.#closed = true;
    this.#response = undefined;
  }

  take(response: unknown): Response {
    const active = this.#response;
    this.close();
    if (!active || active !== response)
      throw new TypeError(
        "Expected the current operation's continuation result",
      );
    return active;
  }
}
