import type { Operation } from "@voyd-lang/lib/abi.js";
import type { Site } from "../contract.js";
import { fromHost } from "../data.js";
import { checkOperation } from "../grants/contracts.js";
import type { OperationTable } from "../grants/policy.js";
import { UnhandledCapabilityError, VoydExit } from "./errors.js";
import type { Invocation } from "./machine.js";
import type { EffectControl } from "./options.js";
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
export function performAdapterOperation({
  ctx,
  site,
  args,
  operations,
  via,
}: {
  ctx: Invocation;
  site: Site;
  args: unknown[];
  operations: OperationTable;
  via: string;
}) {
  checkCancelled(ctx.cancellation);
  return dispatch({
    ctx,
    site,
    inputs: () => args,
    delegated: operations,
    via,
  });
}

function dispatch({
  ctx,
  site,
  inputs,
  delegated,
  via,
}: {
  ctx: Invocation;
  site: Site;
  inputs: () => unknown[];
  delegated?: OperationTable;
  via?: string;
}) {
  const op = site.operation!;
  const portable = delegated !== undefined;
  const { policy } = ctx.scope.grants;
  policy?.checkSite?.(op);
  const grant = (delegated ?? policy?.operations)?.get(op.id);
  if (!grant)
    throw new UnhandledCapabilityError(
      `No handler granted for ${op.label} (${op.id})`,
      site.span,
      { operation: op, via },
    );
  if (grant.contract) checkOperation(ctx.artifact, op, grant.contract);
  const { handler } = grant;
  const values = inputs();
  if (op.id === "voyd.std.output.write" || op.id === "voyd.std.stderr.write") {
    if (typeof values[0] !== "string")
      throw new TypeError("Output.write expects text");
    ctx.scope.task.group.output(values[0]);
  } else if (op.id === "voyd.std.output.write_bytes") {
    if (!(values[0] instanceof Uint8Array))
      throw new TypeError("WriteStdout.write_bytes expects bytes");
    ctx.scope.task.group.output(values[0]);
  } else if (op.id === "voyd.std.log.write") {
    const message = (values[0] as { message?: unknown })?.message;
    if (typeof message !== "string")
      throw new TypeError("Log.write expects an entry");
    ctx.scope.task.group.output(message);
  }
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
  return bridge.projectArguments(ctx, op.params, vector);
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
  const { ending, value, exitCode } = control.take(response);
  if (ending) {
    if (!ctx.scope.end)
      throw new TypeError(
        "Only a public entry can supply a host termination result",
      );
    if (exitCode !== undefined)
      return ctx.scope.task.group.end(new VoydExit(exitCode));
    return ctx.scope.end(value);
  }
  return portable ? value : fromHost(ctx, op.result, value);
}

type Response = { ending: boolean; value: unknown; exitCode?: number };

/** A response can only be consumed by the exact operation that created it. */
export class Control implements EffectControl {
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
  exit = (code: number) => {
    if (!Number.isInteger(code) || code < -2147483648 || code > 2147483647)
      throw new RangeError("Expected an i32 exit code");
    return this.#claim(true, undefined, code);
  };
  tail = (value?: unknown) => {
    if (this.operation.mode !== "tail")
      throw new TypeError("Expected a resume continuation");
    return this.#claim(false, value);
  };

  #claim(ending: boolean, value: unknown, exitCode?: number) {
    if (this.#closed || this.#response || this.#cancellation.aborted) {
      throw new TypeError("The operation continuation is no longer active");
    }
    this.#response = Object.freeze({ ending, value, exitCode });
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
