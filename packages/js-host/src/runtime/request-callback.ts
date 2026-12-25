import type {
  CallbackEntry,
  RequestEntry,
  Signature,
} from "@voyd-lang/lib/abi.js";
import { requestPlan } from "@voyd-lang/lib/scalar-entry.js";
import type { RequestCallback } from "../contract.js";
import type { Invocation } from "./machine.js";
import { drive } from "./requests.js";
import { prepareArguments, prepareArrayWriter } from "./scalar-callback.js";
import { checkCancelled, checkRequest } from "./cancellation.js";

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
  entry: RequestEntry | CallbackEntry;
  captures: unknown;
  exported(name: string): CallableFunction;
  onTrap(error: unknown): unknown;
}): RequestCallback | undefined {
  const request = "start" in entry ? entry : undefined;
  const target = "start" in entry ? entry.start : entry.scalar;
  if (!target || (signature.suspending && !request)) return;
  const plan = requestPlan(ctx.artifact.types, signature, entry.captures);
  const stores = request?.writers ?? [];
  if (!plan || plan.arrays.length !== stores.length) return;
  const batches = request?.writers4;
  if (batches && batches.length !== stores.length) return;
  const writers = plan.arrays.map((slot, i) =>
    prepareArrayWriter(slot, {
      store: exported(stores[i]!),
      batch: batches && exported(batches[i]!),
      allocate: exported("$vec") as (size: number) => unknown,
    }),
  );
  const prepare = prepareArguments(plan.inputs, captures, writers);
  const start = exported(target);
  const project = request && exported(request.project);
  const single = plan.results.length === 1;
  const layout = {
    inputs: plan.inputs,
    arrays: plan.arrays.map(({ path, fields }) => ({ path, fields })),
    results: plan.results,
  };
  if (!signature.suspending) {
    if (
      signature.callback?.version !== 1 ||
      signature.callback.captures !== entry.captures ||
      signature.effects.length
    )
      return;
    return {
      ...layout,
      invoke(scope, values, arrays) {
        checkRequest(scope);
        const args = prepare(values, arrays);
        checkRequest(scope);
        checkCancelled(ctx.cancellation);
        return finish(begin(args));
      },
    };
  }
  return {
    ...layout,
    invoke: ({ grants, lifetime }, values, arrays) =>
      ctx.withRequest(
        grants,
        (execution) => {
          const args = prepare(values, arrays);
          checkCancelled(execution.cancellation);
          return drive(execution, begin(args), finish);
        },
        lifetime,
      ),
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
      const result = project ? project(answer) : (answer as number | number[]);
      return single ? [result] : result;
    } catch (error) {
      throw onTrap(error);
    }
  }
}
