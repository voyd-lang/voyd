import type { Inbound, Outbound, Request, Response } from "./protocol";

/** Terminating the worker also stops CPU-bound Wasm that never yields. */
export function createClient() {
  const worker = new Worker(
    new URL("../workers/compiler.worker.ts", import.meta.url),
    {
      type: "module",
    },
  );
  type Pending = {
    timer: number;
    reject(error: Error): void;
    resolve(response: Response): void;
  };
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let stopped = false;

  const stop = (message = "Stopped.") => {
    worker.terminate();
    stopped = true;
    for (const { timer, reject } of pending.values()) {
      window.clearTimeout(timer);
      reject(new Error(message));
    }
    pending.clear();
  };

  worker.onmessage = ({ data }: MessageEvent<Outbound>) => {
    const job = pending.get(data.id);
    if (!job) return;
    window.clearTimeout(job.timer);
    pending.delete(data.id);
    job.resolve(data.response);
  };
  worker.onerror = (event) =>
    stop(event.message || "The compiler worker could not start.");
  worker.onmessageerror = () => stop("Could not read the worker response.");

  const send = (request: Request) =>
    new Promise<Response>((resolve, reject) => {
      if (stopped)
        throw new Error("Run the program again to restart the worker.");
      const id = ++nextId;
      const timer = window.setTimeout(
        () => stop("Run exceeded the 30 second limit."),
        30_000,
      );
      pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, request } satisfies Inbound);
    });

  return { send, stop };
}

export type Client = ReturnType<typeof createClient>;
