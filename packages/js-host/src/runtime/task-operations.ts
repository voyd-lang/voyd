import { TaskStatus } from "@voyd-lang/lib/abi.js";
import type { Site } from "../contract.js";
import type { Invocation } from "./machine.js";
import { waitFor } from "./suspension.js";
import { Task, type TaskResult } from "./task.js";

export const taskPrimitives = {
  task_await(ctx: Invocation, site: Site, [handle]: unknown[]) {
    const task = taskFor(ctx, site, handle);
    if (task === ctx.scope.task)
      return ctx.panic(site.span, "Task cannot wait on itself");
    return task.observe(ctx);
  },
  task_cancel(ctx: Invocation, site: Site, [handle]: unknown[]) {
    return taskFor(ctx, site, handle).cancel();
  },
  task_yield(ctx: Invocation) {
    const { clock } = ctx.scope.grants;
    const { signal } = ctx;
    const nextTurn = new Promise<void>((wake) => {
      if (clock?.scheduleTask) {
        clock.scheduleTask(wake, signal);
        return;
      }
      const handle = setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        wake();
      }, 0);
      const cancel = () => clearTimeout(handle);
      signal.addEventListener("abort", cancel, { once: true });
    });
    return waitFor(ctx, nextTurn);
  },
};

/** The scheduler reports completion. Its Wasm caller knows the result
 * specialization, including how to snapshot a shared answer for each read. */
export function taskResult(
  ctx: Invocation,
  index: number,
  outcome: TaskResult,
) {
  const { machine } = ctx;
  const finish = (status: number, payload: unknown) =>
    machine.bridge.raw(machine.call("$taskResult", index, status, payload));
  if (outcome.kind === "ok") return finish(TaskStatus.Ok, outcome.value);
  if (outcome.kind === "cancel") return finish(TaskStatus.Cancelled, null);
  const { error } = outcome;
  const message = error instanceof Error ? error.message : String(error);
  return finish(TaskStatus.Error, machine.bridge.pack(message, "String"));
}

export function spawn(ctx: Invocation, site: Site, request: unknown) {
  const work = (child: Task) => ctx.fork(request, child);
  const { task } = ctx.scope;
  const handle =
    site.op === "task_detach" ? task.group.detach(work) : task.child(work);
  // Put the parent behind the child's first turn, preserving child-first
  // ordering even when both are about to make a synchronous host call.
  return Promise.resolve(ctx.machine.bridge.opaque(handle, site.type));
}

function taskFor(ctx: Invocation, site: Site, handle: unknown): Task {
  if (!(handle instanceof Task) || handle.group !== ctx.scope.task.group) {
    return ctx.panic(site.span, "Task handle belongs to another run");
  }
  return handle;
}
