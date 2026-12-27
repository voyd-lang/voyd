import type { RequestGrants } from "./runtime/options.js";

export type RequestScope = {
  grants: RequestGrants;
  lifetime: RequestLifetime;
};

/** A transport can end a request before the server shuts down. Allocate a
 * platform signal only when an adapter asks for it. A retained control can
 * still observe the original close after the server has stopped. */
export class RequestLifetime {
  #closed: "client" | "server" | undefined;
  #controller?: AbortController;
  #signal?: AbortSignal;
  #waiting?: Set<() => void>;

  constructor(readonly server: AbortSignal) {}

  get aborted() {
    return this.#closed !== undefined || this.server.aborted;
  }

  get signal() {
    if (this.#signal) return this.#signal;
    if (this.#closed === "client") return (this.#signal = AbortSignal.abort());
    this.#controller = new AbortController();
    return (this.#signal = AbortSignal.any([
      this.server,
      this.#controller.signal,
    ]));
  }

  /** The runtime can wait for a disconnect without creating a signal. */
  onClose(cancel: () => void) {
    const waiting = (this.#waiting ??= new Set());
    if (this.#closed) cancel();
    else waiting.add(cancel);
    return () => waiting.delete(cancel);
  }

  close() {
    if (this.#closed) return;
    this.#closed = this.server.aborted ? "server" : "client";
    this.#controller?.abort();
    this.#waiting?.forEach((cancel) => cancel());
    this.#waiting = undefined;
  }
}
