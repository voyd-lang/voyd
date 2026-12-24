import { OutcomeStatus } from "@voyd-lang/lib/abi.js";
import type { Site } from "../contract.js";
import { located, UnhandledCapabilityError } from "./errors.js";
import { external } from "./external.js";
import { hostCall } from "./host-call.js";
import type { Invocation } from "./machine.js";
import { waitFor } from "./suspension.js";
import { spawn, taskPrimitives, taskResult } from "./task-operations.js";
import { checkCancelled } from "./cancellation.js";

type Finish<T> = (answer: unknown) => T;
type Request = { ctx: Invocation; handle: unknown; site: Site; index: number };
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
      return abandon(request, error);
    } finally {
      release?.();
    }
    step = advance(ctx, resume(request, answer));
  }
  return finish(step.value);
}

function advance(ctx: Invocation, outcome: unknown): Step {
  const { machine } = ctx;
  for (;;) {
    const status = machine.call("$status", outcome);
    if (status === OutcomeStatus.Done) return { done: true, value: outcome };
    if (status !== OutcomeStatus.Request)
      throw new Error("Expected a live Voyd request");
    const index = machine.call("$site", outcome);
    const request = {
      ctx,
      handle: outcome,
      index,
      site: ctx.artifact.sites[index],
    };
    let answer: unknown;
    try {
      checkCancelled(ctx.cancellation);
      const response = service(request);
      if (response instanceof Promise)
        return { done: false, request, response };
      answer = pack(request, response);
    } catch (error) {
      return abandon(request, error);
    }
    outcome = resume(request, answer);
  }
}

function resume({ ctx, handle }: Request, answer: unknown) {
  const { machine } = ctx;
  try {
    return machine.enter(ctx, "$resume", handle, answer);
  } catch (error) {
    // A malformed reply leaves the original request intact. A trap in
    // resumed user code has already consumed it and unwound the stack.
    if (machine.call("$status", handle) === OutcomeStatus.Request)
      machine.call("$cancel", handle);
    throw error;
  }
}

function pack({ ctx, site }: Request, response: unknown) {
  checkCancelled(ctx.cancellation);
  return ctx.machine.bridge.pack(response, site.type);
}

function abandon({ ctx, handle, site }: Request, error: unknown): never {
  ctx.machine.call("$cancel", handle);
  throw located(error, site.span);
}

function service({ ctx, handle, site, index }: Request): unknown {
  const { op } = site;
  ctx.requireAsync(site);
  if (op === "task_spawn" || op === "task_detach")
    return spawn(ctx, site, handle);
  const vector = ctx.machine.call("$args", handle);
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
    );
  const result = primitives[op](ctx, site, args);
  return waitFor(ctx, result) ?? result;
}
