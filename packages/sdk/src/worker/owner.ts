import {
  CancelledRunError,
  ExecutionLimitError,
  type OperationTable,
  type ResolvedPolicy,
  type RunStats,
} from "@voyd-lang/js-host";
import {
  discardPromise,
  HostControl,
  waitForHost,
} from "@voyd-lang/js-host/worker.js";
import type { RunIsolated } from "../sandbox.js";
import { failure, restore, unwrap } from "./errors.js";
import { encode, write } from "./sync.js";
import type {
  Answer,
  FromWorker,
  Request,
  Start,
  ToWorker,
} from "./protocol.js";

type Worker = { send(message: ToWorker): void; terminate(): void };
type CreateWorker = (
  receive: (message: FromWorker) => void,
  fail: (error: unknown) => void,
) => Worker;

/** The owner can always terminate guest execution, including a Wasm call
 * that never suspends. Host closures stay in the owner's realm. */
export function isolated(create: CreateWorker): RunIsolated {
  return (request, measure) => {
    const { signal, policy, onDetachedFailure } = request;
    const result = Promise.withResolvers<unknown>();
    const detachedFailures: unknown[] = [];
    const calls = new Map<number, AbortController>();
    const ports = new Map<number, PromiseWithResolvers<Answer>>();
    let serial = 0;
    let stats: RunStats = {
      activeTasks: 1,
      spawnedTasks: 0,
      pendingContinuations: 0,
    };
    let worker: Worker | undefined;
    let overflow: Uint8Array | undefined;
    let done = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const abort = () => cancel(signal?.reason);
    const timeout = policy.limits.timeoutMs;
    const expires =
      timeout === undefined ? Infinity : performance.now() + timeout;
    try {
      if (signal?.aborted) abort();
      else {
        signal?.addEventListener("abort", abort, { once: true });
        if (timeout !== undefined) deadline = setTimeout(expire, timeout);
        worker = create(receive, fail);
        worker.send(describe(request, measure));
      }
    } catch (error) {
      fail(error);
    }

    return {
      outcome: result.promise,
      cancel,
      detachedFailures,
      stats: () => ({ ...stats }),
    };

    function expire() {
      fail(new ExecutionLimitError("timeoutMs", timeout!));
    }
    function cancel(reason?: unknown) {
      fail(new CancelledRunError(reason));
    }
    function fail(error: unknown) {
      if (done) return;
      close(error instanceof CancelledRunError ? error.reason : error);
      result.reject(error);
    }
    function close(reason?: unknown) {
      done = true;
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      worker?.terminate();
      worker = undefined;
      stats = { ...stats, activeTasks: 0, pendingContinuations: 0 };
      for (const controller of calls.values()) controller.abort(reason);
      calls.clear();
      for (const port of ports.values())
        port.reject(new CancelledRunError(reason));
      ports.clear();
      overflow = undefined;
    }

    function receive(message: FromWorker) {
      if (done) return;
      if (performance.now() >= expires) return expire();
      try {
        switch (message.type) {
          case "done": {
            stats = message.stats ?? stats;
            const value = unwrap(message.answer);
            close();
            result.resolve(value);
            return;
          }
          case "detached": {
            const error = restore(message.error);
            detachedFailures.push(error);
            try {
              onDetachedFailure?.(error);
            } catch (error) {
              detachedFailures.push(error);
            }
            return;
          }
          case "stats":
            stats = message.stats;
            return;
          case "cancel":
            calls.get(message.id)?.abort();
            calls.delete(message.id);
            return;
          case "performed":
            ports.get(message.id)?.resolve(message.answer);
            ports.delete(message.id);
            return;
          case "sync":
            overflow = write(message.buffer, syncReply(policy, message));
            return;
          case "read":
            if (!overflow) throw new Error("Unexpected synchronous read");
            overflow = write(message.buffer, overflow);
            return;
          default:
            void respond(message).catch(fail);
        }
      } catch (error) {
        fail(error);
      }
    }

    async function respond(message: Request & { id: number }) {
      const { id } = message;
      const controller = new AbortController();
      calls.set(id, controller);
      let answer: Answer;
      try {
        answer = await invoke({
          policy,
          message,
          signal: controller.signal,
          perform,
        });
      } catch (error) {
        answer = { error: failure(error) };
      }
      if (!calls.delete(id)) return;
      if (performance.now() >= expires) return expire();
      worker?.send({ type: "answer", id, answer });

      function perform(index: number, args: unknown[]) {
        if (done || !calls.has(id))
          throw new TypeError("Inactive adapter operation");
        const port = Promise.withResolvers<Answer>();
        const child = ++serial;
        worker?.send({ type: "perform", id: child, parent: id, index, args });
        ports.set(child, port);
        return port.promise.then(unwrap);
      }
    }
  };
}

function describe(
  request: Parameters<RunIsolated>[0],
  measure: boolean,
): Start {
  const { entryName, wasm, args, argsFormat, policy } = request;
  const operations = (table: OperationTable) =>
    new Map([...table].map(([id, grant]) => [id, grant.contract]));
  const { maxTasks, maxOutputBytes } = policy.limits;
  return {
    type: "start",
    measure,
    entryName,
    wasm,
    args,
    argsFormat,
    limits: { maxTasks, maxOutputBytes },
    schedule: !!policy.yieldTask,
    operations: operations(policy.operations),
    externals: new Map(
      [...policy.externals].map(([key, binding]) => [
        key,
        {
          portable: binding.adapter.transport === "component",
          external: binding.external,
          operations: operations(binding.operations),
        },
      ]),
    ),
  };
}

async function invoke({
  policy,
  message,
  signal,
  perform,
}: {
  policy: ResolvedPolicy;
  message: Request;
  signal: AbortSignal;
  perform: (index: number, args: unknown[]) => Promise<unknown>;
}): Promise<Answer> {
  if (message.type === "yield") {
    await waitForHost(signal, policy.yieldTask!(signal));
    return { value: undefined };
  }
  if (message.type === "external") {
    const { invoke, portable } = method(policy, message.key, "async");
    const context = { signal, ...(portable && { perform }) };
    const response = invoke.apply(context, message.args as never[]);
    return { value: await waitForHost(signal, response) };
  }
  const { via, operation, span, args } = message;
  const table =
    via === undefined
      ? policy.operations
      : policy.externals.get(via)?.operations;
  const grant = table?.get(operation.id);
  if (!grant) throw new TypeError("Operation is not granted");
  const control = new HostControl(operation, span, signal);
  try {
    const { handler } = grant;
    return control.take(await waitForHost(signal, handler(control, ...args)));
  } finally {
    control.close();
  }
}

function method(policy: ResolvedPolicy, key: string, kind: "sync" | "async") {
  const binding = policy.externals.get(key);
  if (!binding || binding.external.kind !== kind)
    throw new TypeError("Adapter function is not granted");
  const { adapter, external } = binding;
  return {
    invoke: adapter.implementation[external.interfaceId][external.functionName],
    portable: adapter.transport === "component",
  };
}

function syncReply(
  policy: ResolvedPolicy,
  message: Extract<FromWorker, { type: "sync" }>,
) {
  try {
    const { invoke } = method(policy, message.key, "sync");
    const value = invoke.apply(
      { signal: new AbortController().signal },
      message.args as never[],
    );
    if (discardPromise(value))
      throw new TypeError("Synchronous external returned a promise");
    return encode({ value: structuredClone(value) });
  } catch (error) {
    return encode({ error: failure(error) });
  }
}
