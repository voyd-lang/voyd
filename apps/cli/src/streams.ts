import type { Writable } from "node:stream";

/** One queue and one unread suffix for both kinds of stdin operation. */
export function standardInput() {
  const closed = new AbortController();
  let pending = Buffer.alloc(0);
  let idle = Promise.resolve();

  function serial<T>(
    signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>,
  ) {
    const next = idle.then(() => {
      const active = AbortSignal.any([signal, closed.signal]);
      active.throwIfAborted();
      return run(active);
    });
    idle = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async function refill(signal: AbortSignal) {
    signal.throwIfAborted();
    if (pending.length) return true;
    const stream = process.stdin;
    if (stream.readableEnded || stream.destroyed) return false;
    pending = await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
      function cleanup() {
        stream.pause();
        stream.off("data", data);
        stream.off("end", end);
        stream.off("close", end);
        stream.off("error", fail);
        signal.removeEventListener("abort", cancel);
      }
      function data(chunk: Buffer<ArrayBuffer>) {
        cleanup();
        resolve(chunk);
      }
      function end() {
        data(Buffer.alloc(0));
      }
      function fail(error: unknown) {
        cleanup();
        reject(error);
      }
      function cancel() {
        fail(signal.reason);
      }
      signal.addEventListener("abort", cancel, { once: true });
      stream.once("error", fail);
      stream.once("end", end);
      stream.once("close", end);
      stream.once("data", data);
      stream.resume();
    });
    return pending.length > 0;
  }

  return {
    close: () => closed.abort(),
    bytes: (max: number, signal: AbortSignal) =>
      serial(signal, async (active) => {
        if (!(await refill(active))) return undefined;
        const chunk = pending.subarray(0, max);
        pending = pending.subarray(chunk.length);
        return chunk;
      }),
    line: (signal: AbortSignal) =>
      serial(signal, async (active) => {
        const pieces: Buffer[] = [];
        while (await refill(active)) {
          const end = pending.indexOf(10);
          if (end >= 0) {
            pieces.push(pending.subarray(0, end));
            pending = pending.subarray(end + 1);
            return Buffer.concat(pieces).toString("utf8").replace(/\r$/, "");
          }
          pieces.push(pending);
          pending = Buffer.alloc(0);
        }
        return pieces.length
          ? Buffer.concat(pieces).toString("utf8")
          : undefined;
      }),
  };
}

/** Wait for a completed write before the guest requests the next chunk. */
export function writeBytes(stream: Writable, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    // Node signals a failed write through both the callback and the error event.
    stream.once("error", reject);
    stream.write(bytes, (error) => {
      if (error) return reject(error);
      stream.off("error", reject);
      resolve();
    });
  });
}
