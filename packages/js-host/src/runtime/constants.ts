import type { Site } from "../contract.js";
import type { Invocation } from "./machine.js";
import { waitFor } from "./suspension.js";
import { checkCancelled } from "./task.js";

export type Initialization = {
  kind: "pending";
  result?: Promise<unknown>;
  waitingFor?: Initialization;
};
export type Constant = Initialization | { kind: "ready"; value: unknown };

/** Successful initializers are shared across the whole instance. A local
 * handler can suspend despite the empty outward effect row. Concurrent reads
 * join that work and clients can never observe partially initialized storage. */
export function constant(ctx: Invocation, site: Site): unknown {
  const { constants, context } = ctx.machine;
  const target = site.name!;
  const cached = constants.get(target);
  if (cached?.kind === "ready") return cached.value;

  const state: Initialization = cached ?? { kind: "pending" };
  const owner = ctx.scope.initializer;
  if (owner) {
    // Two independent readers can enter opposite ends of a dependency cycle.
    for (
      let dep: Initialization | undefined = state;
      dep;
      dep = dep.waitingFor
    ) {
      if (dep === owner) ctx.panic(site.span, "Recursive constant initializer");
    }
    owner.waitingFor = state;
  }
  if (cached) {
    if (!cached.result)
      return ctx.panic(site.span, "Recursive constant initializer");
    ctx.requireAsync(site);
    return waitFor(ctx, cached.result);
  }

  const finish = (value: unknown) => {
    constants.set(target, { kind: "ready", value });
    return value;
  };
  const fail = (error: unknown): never => {
    constants.delete(target);
    throw error;
  };
  constants.set(target, state);
  try {
    // A closed initializer may still call a pure external. Carry the explicit
    // adapter grant without dynamic handlers or effect capabilities.
    const value = ctx.call({ target, captures: [] }, [], {
      grants: { adapters: ctx.scope.grants.adapters },
      task: context.scope.task,
      sync: ctx.synchronous,
      initializer: state,
    });
    if (!(value instanceof Promise)) return finish(value);
    state.result = value.then(finish, fail);
    if (ctx.scope.task === context.scope.task) return state.result;
    // The first reader joins this closed computation before leaving the run.
    return state.result.then((result) => {
      checkCancelled(ctx.signal);
      return result;
    });
  } catch (error) {
    return fail(error);
  }
}
