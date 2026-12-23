import type { Closure, Place, Site } from "../contract.js";
import { cell, copy } from "../values.js";
import { hostCall } from "./host-call.js";
import type { Task } from "./task.js";
import type { Invocation } from "./machine.js";

type Clauses = {
  callbacks: Map<string, Closure>;
  parent?: Handler;
};
type Prompt = Clauses & {
  kind: "prompt";
  answer: string;
  childResult?: string;
  completion?: PromiseWithResolvers<unknown>;
};
type Installed = Clauses & {
  kind: "with";
  access: { writing: boolean; readers: number };
};
export type Handler = Prompt | Installed;

export function install(
  ctx: Invocation,
  site: Site,
  [body, ...callbacks]: Closure[],
) {
  const handlers: Installed = {
    ...clauses(ctx, site, callbacks),
    kind: "with",
    access: { writing: false, readers: 0 },
  };
  return ctx.call(body, [], { ...ctx.scope, handlers });
}

/**
 * JSPI supplies the suspended Wasm stack. A prompt owns the destination of the
 * body's result. A resume operation switches that destination to its clause.
 * Once the clause returns, its result flows to the previous destination.
 */
export function prompt(
  ctx: Invocation,
  site: Site,
  [body, ...callbacks]: Closure[],
) {
  const handlers: Prompt = {
    ...clauses(ctx, site, callbacks),
    kind: "prompt",
    answer: ctx.artifact.functions[body.target].result,
  };
  const start = () => ctx.call(body, [], { ...ctx.scope, handlers });
  if (ctx.synchronous) {
    try {
      return start();
    } catch (error) {
      if (error instanceof Abandon && error.prompt === handlers)
        return error.value;
      throw error;
    }
  }
  return runPrompt(handlers, start);
}

// Each asynchronous stack has its own delimiter. An installed receiver stays
// shared and keeps the same exclusion guard across all participating stacks.
export function callTask(ctx: Invocation, fn: Closure, task: Task): unknown {
  type Start = (handler?: Handler) => unknown;
  const places = new Map<Place, Place>();
  const fork = (handler: Handler | undefined, start: Start): unknown => {
    if (!handler) return start();
    return fork(handler.parent, (parent) => {
      if (handler.kind === "with") return start({ ...handler, parent });
      const delimiter: Prompt = {
        kind: "prompt",
        answer: handler.answer,
        childResult: ctx.artifact.functions[fn.target].result,
        callbacks: forkCallbacks(ctx, handler.callbacks, places),
        parent,
      };
      return runPrompt(delimiter, () => start(delimiter));
    });
  };
  return fork(ctx.scope.handlers, (handlers) =>
    ctx.call(fn, [], { ...ctx.scope, task, handlers }),
  );
}

/** A clause can write lexical storage in its own task. An inherited clause
 * must never retain a loan or a path into its parent's locals. Snapshot at
 * spawn, sharing each replacement cell across the child's entire stack. */
function forkCallbacks(
  ctx: Invocation,
  callbacks: Map<string, Closure>,
  places: Map<Place, Place>,
) {
  const result = new Map<string, Closure>();
  for (const [id, callback] of callbacks) {
    const { target, captures } = callback;
    const { params } = ctx.artifact.functions[target];
    if (!captures.some((_, i) => params[i] === "$place")) {
      result.set(id, callback);
      continue;
    }
    const values = captures.map((value, i) => {
      if (params[i] !== "$place") return value;
      const source = value as Place;
      const local = places.get(source) ?? cell(copy(source.get()));
      places.set(source, local);
      return local;
    });
    result.set(id, { target, captures: values });
  }
  return result;
}

function runPrompt(handlers: Prompt, start: () => unknown) {
  const result = Promise.withResolvers<unknown>();
  handlers.completion = result;
  void Promise.resolve(start()).then(
    (value) => handlers.completion!.resolve(value),
    (error) => {
      if (error instanceof Abandon && error.prompt === handlers) {
        handlers.completion!.resolve(error.value);
      } else {
        handlers.completion!.reject(error);
      }
    },
  );
  return result.promise;
}

export function perform(ctx: Invocation, site: Site, args: unknown[]): unknown {
  const operation = site.operation!;
  for (let handler = ctx.scope.handlers; handler; handler = handler.parent) {
    const callback = handler.callbacks.get(operation.id);
    if (!callback) continue;
    if (handler.kind === "with") {
      return callInstalled({
        handler,
        mutable: !!operation.mutable,
        call: () => ctx.invoke(callback, args),
        ctx,
        site,
      });
    }
    const parent = { ...ctx.scope, handlers: handler.parent };
    const call = (continuation: Continuation | null) =>
      ctx.call(callback, [continuation, ...args], parent);
    if (operation.mode === "tail") return call(null);
    // A resumable clause consumes the whole delimiter's answer. The child
    // has its own stack and may return a different type than its parent's
    // try expression. Never reinterpret one result as the other in Wasm.
    if (handler.childResult !== undefined) {
      const canonical = (id: string) => ctx.artifact.types[id]?.canonical ?? id;
      if (canonical(handler.childResult) !== canonical(handler.answer)) {
        ctx.panic(
          site.span,
          `Inherited handler for ${operation.label} expects ${handler.answer}, but the child returns ${handler.childResult}. Install the handler inside the child.`,
        );
      }
    }
    return callResumable(ctx, handler, call);
  }
  return hostCall(ctx, site, args);
}

export function resume(
  ctx: Invocation,
  site: Site,
  [continuation, value]: unknown[],
) {
  if (
    !(continuation instanceof Continuation) ||
    !continuation.active ||
    continuation.used
  ) {
    return ctx.panic(site.span, "Continuation is no longer active");
  }
  ctx.requireAsync(site);
  continuation.used = true;
  const result = Promise.withResolvers<unknown>();
  continuation.prompt.completion = result;
  continuation.answer!.resolve(value);
  return result.promise;
}

function clauses(ctx: Invocation, site: Site, callbacks: Closure[]): Clauses {
  const entries = (site.names ?? []).map(
    (name, i) => [name, callbacks[i]] as const,
  );
  return { callbacks: new Map(entries), parent: ctx.scope.handlers };
}

class Abandon {
  constructor(
    readonly prompt: Prompt,
    readonly value: unknown,
  ) {}
}

class Continuation {
  active = true;
  used = false;
  answer?: PromiseWithResolvers<unknown>;
  constructor(readonly prompt: Prompt) {}
}

function callResumable(
  ctx: Invocation,
  delimiter: Prompt,
  call: (c: Continuation) => unknown,
) {
  const continuation = new Continuation(delimiter);
  if (ctx.synchronous) {
    try {
      const value = call(continuation);
      throw new Abandon(delimiter, value);
    } finally {
      continuation.active = false;
    }
  }
  const outer = delimiter.completion!;
  const answer = Promise.withResolvers<unknown>();
  continuation.answer = answer;
  ctx.scope.task.group.stats.pendingContinuations++;
  const settle = (success: boolean, value: unknown) => {
    continuation.active = false;
    ctx.scope.task.group.stats.pendingContinuations--;
    if (continuation.used) {
      if (success) outer.resolve(value);
      else outer.reject(value);
    } else {
      // Unwind the body first. In particular any access or installed receiver
      // held across this request must be released before execution can continue.
      answer.reject(success ? new Abandon(delimiter, value) : value);
    }
  };
  try {
    void Promise.resolve(call(continuation)).then(
      (value) => settle(true, value),
      (error) => settle(false, error),
    );
  } catch (error) {
    settle(false, error);
  }
  return answer.promise;
}

function callInstalled({
  handler,
  mutable,
  call,
  ctx,
  site,
}: {
  handler: Installed;
  mutable: boolean;
  call: () => unknown;
  ctx: Invocation;
  site: Site;
}): unknown {
  if (handler.access.writing || (mutable && handler.access.readers)) {
    ctx.panic(site.span, "Conflicting access to an installed receiver");
  }
  if (mutable) handler.access.writing = true;
  else handler.access.readers++;
  const release = () => {
    if (mutable) handler.access.writing = false;
    else handler.access.readers--;
  };
  try {
    const result = call();
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {
    release();
    throw error;
  }
}
