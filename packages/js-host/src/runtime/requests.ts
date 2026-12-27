import { OutcomeStatus } from "@voyd-lang/lib/abi.js";
import type { Site } from "../contract.js";
import {
  CancelledRunError,
  located,
  suppress,
  UnhandledCapabilityError,
  Unwinding,
} from "./errors.js";
import { external } from "./external.js";
import { hostCall } from "./host-call.js";
import type { Invocation } from "./machine.js";
import { waitFor } from "./suspension.js";
import { spawn, taskPrimitives, taskResult } from "./task-operations.js";
import { checkCancelled } from "./cancellation.js";

type Finish<T> = (answer: unknown) => T;
type Request = {
  ctx: Invocation;
  owner: Invocation;
  handle: unknown;
  site: Site;
  index: number;
  failure?: Unwinding;
};
type Step =
  | { done: true; value: unknown }
  | { done: false; request: Request; response: Promise<unknown> };

/** Drive ordinary Wasm calls to completion on the caller's turn. One async
 * loop owns all later waits, including repeated waits in a long-running task. */
export function drive<T>(
  ctx: Invocation,
  outcome: unknown,
  finish: Finish<T>,
): T | Promise<T> {
  const step = advance(ctx, outcome);
  return step.done ? finish(step.value) : drain(step, finish);
}

async function drain<T>(step: Step, finish: Finish<T>): Promise<T> {
  while (!step.done) {
    const { request, response } = step;
    const { ctx, handle } = request;
    const release = ctx.scope.task.group.trackPending(
      () => 1 + ctx.machine.call("$pending", handle),
    );
    let answer: unknown;
    try {
      answer = pack(request, await response);
    } catch (error) {
      release?.();
      step = advance(request.owner, abandon(request, error));
      continue;
    }
    release?.();
    step = advance(request.owner, resume(request, answer));
  }
  return finish(step.value);
}

function advance(ctx: Invocation, outcome: unknown): Step {
  const { machine } = ctx;
  for (;;) {
    const failure = outcome instanceof Unwinding ? outcome : undefined;
    if (failure) outcome = failure.outcome;
    const index = machine.requestSite(outcome);
    if (index === undefined) {
      if (failure) throw failure.primary;
      return { done: true, value: outcome };
    }
    const cleaning = machine.cleanup && machine.call("$cleaning", outcome);
    const request = {
      ctx: cleaning ? ctx.shielded() : ctx,
      owner: ctx,
      failure,
      handle: outcome,
      index,
      site: ctx.artifact.sites[index],
    };
    let answer: unknown;
    try {
      checkCancelled(request.ctx.cancellation);
      const response = service(request);
      if (response instanceof Promise)
        return { done: false, request, response };
      answer = pack(request, response);
    } catch (error) {
      outcome = abandon(request, error);
      continue;
    }
    outcome = resume(request, answer);
  }
}

function resume(request: Request, answer: unknown) {
  const { ctx, owner, handle } = request;
  const { machine } = ctx;
  if (ctx !== owner && owner.cancellation.aborted) {
    machine.call("$cancelAfter", handle);
    request.failure ??= new Unwinding(
      new CancelledRunError(owner.cancellation.reason),
      handle,
    );
  }
  try {
    const outcome = machine.resume(ctx, handle, answer);
    return carry(request.failure, outcome);
  } catch (error) {
    // A malformed reply leaves the request intact. A trap in resumed
    // user code has already consumed it and started unwinding.
    if (machine.call("$status", handle) === OutcomeStatus.Request)
      return abandon(request, error);
    throw request.failure ? suppress(request.failure.primary, error) : error;
  }
}

function carry(failure: Unwinding | undefined, outcome: unknown) {
  if (!failure) return outcome;
  if (outcome instanceof Unwinding)
    return new Unwinding(
      suppress(failure.primary, outcome.primary),
      outcome.outcome,
    );
  return new Unwinding(failure.primary, outcome);
}

function pack({ ctx, site }: Request, response: unknown) {
  checkCancelled(ctx.cancellation);
  return ctx.machine.bridge.pack(response, site.type);
}

function abandon(
  { ctx, owner, handle, site, failure }: Request,
  error: unknown,
) {
  const { machine } = ctx;
  if (!machine.cleanup) {
    machine.call("$cancel", handle);
    throw located(error, site.span);
  }
  if (
    !failure &&
    owner.cancellation.aborted &&
    !(error instanceof CancelledRunError)
  )
    failure = new Unwinding(
      new CancelledRunError(owner.cancellation.reason),
      handle,
    );
  const raised = located(error, site.span);
  const primary = failure ? suppress(failure.primary, raised) : raised;
  try {
    const outcome = machine.enter(ctx.shielded(), "$abandon", handle);
    return carry(new Unwinding(primary, handle), outcome);
  } catch (next) {
    throw suppress(primary, next);
  }
}

function service({ ctx, handle, site, index }: Request): unknown {
  const { op } = site;
  ctx.requireAsync(site);
  if (op === "task_spawn" || op === "task_detach")
    return spawn(ctx, site, handle);
  const vector = ctx.machine.requestArguments(handle);
  if (op === "perform") return hostCall(ctx, site, vector);
  const args = ctx.machine.bridge.readArgs(vector);
  switch (op) {
    case "external":
      return external(ctx, site, args);
    case "task_yield":
      return taskPrimitives.task_yield(ctx);
    case "task_cancel":
      return taskPrimitives.task_cancel(ctx, site, args);
    case "task_await":
      return taskPrimitives
        .task_await(ctx, site, args)
        .then((result) => taskResult(ctx, index, result));
  }
  const { primitives } = ctx.scope.grants;
  if (!primitives || !Object.hasOwn(primitives, op))
    throw new UnhandledCapabilityError(
      `No grant for Voyd primitive ${op}`,
      site.span,
      { service: op },
    );
  const result = primitives[op](ctx, site, args);
  return waitFor(ctx, result) ?? result;
}
