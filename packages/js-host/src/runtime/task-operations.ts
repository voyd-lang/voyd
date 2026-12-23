import type { Closure, Site } from "../contract.js";
import { copy, variant } from "../values.js";
import { callTask } from "./handlers.js";
import type { Invocation } from "./machine.js";
import { waitFor } from "./suspension.js";
import { Task } from "./task.js";

export const taskPrimitives = {
  task_spawn: spawn(false),
  task_detach: spawn(true),
  task_await(ctx: Invocation, site: Site, [handle]: unknown[]) {
    ctx.requireAsync(site);
    const task = taskFor(ctx, site, handle);
    return waitFor(ctx, task.observe()).then((outcome) => {
      if (outcome.kind === "cancel") return variant("Cancelled");
      if (outcome.kind === "error") {
        const { error } = outcome;
        const message = error instanceof Error ? error.message : String(error);
        return variant("Err", { error: variant("TaskError", { message }) });
      }
      return variant("Ok", { value: copy(outcome.value) ?? variant("Unit") });
    });
  },
  task_cancel(ctx: Invocation, site: Site, [handle]: unknown[]) {
    return taskFor(ctx, site, handle).cancel();
  },
  task_yield(ctx: Invocation, site: Site) {
    ctx.requireAsync(site);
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

function spawn(detached: boolean) {
  return (ctx: Invocation, site: Site, [fn]: Closure[]) => {
    ctx.requireAsync(site);
    const work = (task: Task) => callTask(ctx, fn, task);
    const { task } = ctx.scope;
    return detached ? task.group.detach(work) : task.child(work);
  };
}

function taskFor(ctx: Invocation, site: Site, handle: unknown): Task {
  if (!(handle instanceof Task) || handle.group !== ctx.scope.task.group) {
    return ctx.panic(site.span, "Task handle belongs to another run");
  }
  if (handle === ctx.scope.task)
    return ctx.panic(site.span, "Task cannot wait on itself");
  return handle;
}
