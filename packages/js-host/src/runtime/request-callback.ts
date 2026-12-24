import type { RequestEntry, Signature } from "@voyd-lang/lib/abi.js";
import { requestPlan } from "@voyd-lang/lib/scalar-entry.js";
import type { RequestCallback } from "../contract.js";
import type { Invocation } from "./machine.js";
import { drive } from "./requests.js";
import { prepareArguments, prepareArrayWriter } from "./scalar-callback.js";
import { checkCancelled } from "./task.js";

/** Preserve the ordinary outcome protocol. Only a certified closed function
 * can complete inline, and only the final answer is projected to scalars. */
export function bindRequestCallback({
  ctx,
  signature,
  entry,
  captures,
  exported,
  onTrap,
}: {
  ctx: Invocation;
  signature: Signature;
  entry: RequestEntry;
  captures: unknown;
  exported(name: string): CallableFunction;
  onTrap(error: unknown): unknown;
}): RequestCallback | undefined {
  const plan = requestPlan(ctx.artifact.types, signature, entry.captures);
  if (!plan || plan.arrays.length !== (entry.writers?.length ?? 0)) return;
  const writers = plan.arrays.map((slot, i) =>
    prepareArrayWriter(
      slot,
      exported(entry.writers![i]),
      exported("$vec") as (size: number) => unknown,
    ),
  );
  const prepare = prepareArguments(plan.inputs, captures, writers);
  const start = exported(entry.start);
  const project = exported(entry.project);
  const single = plan.results.length === 1;
  const layout = {
    inputs: plan.inputs,
    arrays: plan.arrays.map(({ path, fields }) => ({ path, fields })),
    results: plan.results,
  };
  if (!signature.suspending) {
    if (signature.callback?.version !== 1 || signature.effects.length) return;
    return {
      ...layout,
      async invoke(grants, values, arrays) {
        if (grants.signal) checkCancelled(grants.signal);
        const args = prepare(values, arrays);
        if (grants.signal) checkCancelled(grants.signal);
        checkCancelled(ctx.signal);
        return finish(begin(args));
      },
    };
  }
  return {
    ...layout,
    invoke: (grants, values, arrays) =>
      ctx.withRequest(grants, async (execution) => {
        const args = prepare(values, arrays);
        checkCancelled(execution.signal);
        return drive(execution, begin(args), finish);
      }),
  };

  function begin(args: unknown[]) {
    try {
      return Reflect.apply(start, undefined, args);
    } catch (error) {
      throw onTrap(error);
    }
  }
  function finish(answer: unknown): readonly number[] {
    try {
      const result = project(answer);
      return single ? [result] : result;
    } catch (error) {
      throw onTrap(error);
    }
  }
}
