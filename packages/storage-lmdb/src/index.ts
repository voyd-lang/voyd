import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { grant, PersistentRead, PersistentWrite } from "@voyd-lang/sdk/grants";
import {
  collectionNames,
  defineStorageProvider,
  failure,
  memoryStorage,
  validateNamespace,
} from "@voyd-lang/sdk/storage";
import type { Handlers, LmdbOptions, LmdbStorage } from "./types.js";

/** Open one host-owned environment. Share this handle across requests and
 * await close() when the last request finishes. No filesystem grant is needed. */
export async function openLmdbCollections({
  path,
  namespace = "default",
  collections,
}: LmdbOptions): Promise<LmdbStorage> {
  if (typeof path !== "string" || !path || path.includes("\0"))
    throw new TypeError("Expected a database directory");
  validateNamespace(namespace);
  const allowed = [...collectionNames(collections)];
  const client = await connect({
    path: resolve(path),
    namespace,
    collections: allowed,
  });
  const memory = memoryStorage({ namespace, collections: [] });
  return defineStorageProvider({
    get: client.bind("get"),
    scanVersioned: client.bind("scanVersioned"),
    commit: client.bind("commit"),
    persistent: [
      grant.capability(PersistentRead, { get: client.bind("persistentGet") }),
      grant.capability(PersistentWrite, {
        set: client.bind("persistentSet"),
        remove: client.bind("persistentRemove"),
      }),
    ],
    temporary: memory.temporary,
    async close() {
      await Promise.all([client.close(), memory.close()]);
    },
  });
}

export type { LmdbOptions, LmdbStorage };

// LMDB reads may incur page faults and writes may wait on another process.
// One worker executes calls synchronously in order. It never retries writes.
async function connect(options: Required<LmdbOptions>) {
  const source = import.meta.url.endsWith(".ts");
  const entry = new URL(
    source ? "./worker.ts" : "./worker.js",
    import.meta.url,
  );
  const worker = new Worker(entry, {
    name: "Voyd LMDB",
    workerData: options,
    execArgv: source
      ? ["--conditions=voyd-source", "--import", import.meta.resolve("tsx")]
      : [],
  });
  const ready = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const pending: Array<(reply: unknown) => void> = [];
  const unavailable = { $variant: "Err", error: { $variant: "Unavailable" } };
  let closed = false;
  worker.on("message", (message) => {
    if (message === "ready") ready.resolve();
    else pending.shift()?.(message);
  });
  worker.on("messageerror", () => pending.shift()?.(unavailable));
  worker.on("error", (error) => {
    if (
      error instanceof Error &&
      /MDB_VERSION_MISMATCH|MDB_INVALID/.test(error.message)
    ) {
      ready.reject(
        new Error(
          "Incompatible LMDB data directory. Use a separate directory for each LMDB file format.",
          { cause: error },
        ),
      );
    } else ready.reject(error);
  });
  worker.on("exit", () => {
    closed = true;
    ready.reject(new Error("LMDB worker closed during startup"));
    for (const resume of pending.splice(0)) resume(unavailable);
    stopped.resolve();
  });
  await ready.promise;
  return {
    bind<K extends keyof Handlers>(operation: K) {
      type Reply = Awaited<ReturnType<Handlers[K]>>;
      return (...args: Parameters<Handlers[K]>) =>
        new Promise<Reply>((resolve) => {
          if (closed) {
            resolve(unavailable as Reply);
            return;
          }
          try {
            worker.postMessage({ operation, args });
            pending.push((value) => resolve(value as Reply));
          } catch (error) {
            resolve(failure(error) as Reply);
          }
        });
    },
    close() {
      if (!closed) {
        closed = true;
        worker.postMessage("close");
      }
      return stopped.promise;
    },
  };
}
