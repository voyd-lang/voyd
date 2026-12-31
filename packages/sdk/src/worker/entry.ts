import {
  runManaged,
  measureWasm,
  CancelledRunError,
  type ManagedRun,
  type OperationTable,
  type ResolvedPolicy,
} from "@voyd-lang/js-host";
import {
  defineVoydPackageAdapter,
  VOYD_PACKAGE_ADAPTER_ABI,
  type VoydPackageAdapterInvocationContext,
} from "@voyd-lang/package-adapter";
import { failure, unwrap } from "./errors.js";
import type {
  Answer,
  FromWorker,
  Operations,
  Request,
  Start,
  ToWorker,
} from "./protocol.js";
import { synchronous } from "./sync.js";

type Perform = (index: number, args: unknown[]) => unknown;
type Port = {
  postMessage(message: FromWorker): void;
  onmessage: (event: MessageEvent<ToWorker>) => void;
};
type InFlight = { answer: (answer: Answer) => void; perform?: Perform };

/** This worker owns exactly one instance. Proxy bindings go through the same
 * contract, continuation, cancellation and budget checks as local calls. */
export function serve(port: Port) {
  const send = (message: FromWorker) => port.postMessage(message);
  const calls = new Map<number, InFlight>();
  let serial = 0;
  let run: ManagedRun | undefined;
  port.onmessage = ({ data }) => {
    if (data.type === "start") void start(data);
    else if (data.type === "answer") calls.get(data.id)?.answer(data.answer);
    else void perform(data);
  };

  async function start(request: Start) {
    let answer: Answer;
    try {
      const { entryName, wasm, args, argsFormat } = request;
      const options = {
        entryName,
        wasm,
        args,
        argsFormat,
        policy: bind(request),
        onDetachedFailure: (error: unknown) =>
          send({ type: "detached", error: failure(error) }),
      };
      if (request.measure) answer = { value: await measureWasm(options) };
      else {
        run = runManaged(options);
        answer = { value: await run.outcome };
      }
    } catch (error) {
      answer = { error: failure(error) };
    }
    try {
      send({ type: "done", stats: run?.stats(), answer });
    } catch (error) {
      send({ type: "done", answer: { error: failure(error) } });
    }
  }

  // A portable provider may invoke only the declared port of the method
  // currently on the stack. Its request re-enters the worker's task scope.
  async function perform({
    parent,
    index,
    args,
    id,
  }: Extract<ToWorker, { type: "perform" }>) {
    try {
      const invoke = calls.get(parent)?.perform;
      if (!invoke) throw new TypeError("Inactive adapter operation");
      const value = await invoke(index, args);
      send({ type: "performed", id, answer: { value } });
    } catch (error) {
      send({ type: "performed", id, answer: { error: failure(error) } });
    }
  }

  function call(request: Request, signal?: AbortSignal, perform?: Perform) {
    const id = ++serial;
    return new Promise<Answer>((resolve, reject) => {
      if (signal?.aborted) throw new CancelledRunError(signal.reason);
      send({ ...request, id });
      const cancel = () => {
        calls.delete(id);
        send({ type: "cancel", id });
        reject(new CancelledRunError(signal?.reason));
      };
      signal?.addEventListener("abort", cancel, { once: true });
      calls.set(id, {
        perform,
        answer: (result) => {
          calls.delete(id);
          signal?.removeEventListener("abort", cancel);
          resolve(result);
        },
      });
      queueMicrotask(() => {
        if (run) send({ type: "stats", stats: run.stats() });
      });
    });
  }

  function operations(granted: Operations, via?: string): OperationTable {
    return new Map(
      [...granted].map(([id, contract]) => [
        id,
        {
          kind: "operation",
          id,
          contract,
          handler: async (control, ...args) => {
            const { operation, span, signal } = control;
            const answer = await call(
              { type: "operation", operation, span, args, via },
              signal,
            );
            const value = unwrap(answer);
            if ("exitCode" in answer && answer.exitCode !== undefined)
              return control.exit(answer.exitCode);
            return "ending" in answer && answer.ending
              ? control.end(value)
              : control.resume(value);
          },
        },
      ]),
    );
  }

  function bind(request: Start): ResolvedPolicy {
    return {
      limits: request.limits,
      operations: operations(request.operations),
      yieldTask: request.schedule
        ? async (signal) => {
            unwrap(await call({ type: "yield" }, signal));
          }
        : undefined,
      externals: new Map(
        [...request.externals].map(([key, provider]) => {
          const { external, portable } = provider;
          const { interfaceId, functionName } = external;
          function invoke(
            this: VoydPackageAdapterInvocationContext & { perform?: Perform },
            ...args: unknown[]
          ) {
            return external.kind === "sync"
              ? synchronous(send, key, args)
              : call(
                  { type: "external", key, args },
                  this.signal,
                  this.perform,
                ).then(unwrap);
          }
          return [
            key,
            {
              external,
              operations: operations(provider.operations, key),
              adapter: {
                ...defineVoydPackageAdapter(
                  {
                    packageName: "voyd-worker-proxy",
                    abiVersion: VOYD_PACKAGE_ADAPTER_ABI,
                    functions: [external],
                  },
                  { [interfaceId]: { [functionName]: invoke } },
                ),
                transport: portable ? "component" : undefined,
              },
            },
          ];
        }),
      ),
    };
  }
}
