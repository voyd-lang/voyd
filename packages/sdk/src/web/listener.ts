import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { RequestLifetime } from "@voyd-lang/js-host";
import type { Router } from "./router.js";
import { textReply, type Reply } from "./response.js";

export type RequestErrorHandler = (
  error: unknown,
  request: {
    method: string;
    path: string;
  },
) => void;
type ListenOptions = {
  host: string;
  port: number;
  signal: AbortSignal;
  router: Router;
  listening(port: number): void;
  onRequestError?: RequestErrorHandler;
};

/** Keep the WebAssembly serve call suspended while its listener is alive. */
export async function listen(options: ListenOptions): Promise<void> {
  const { signal, host, port } = options;
  signal.throwIfAborted();
  const requests = requestHandler(options);
  const server = createServer(requests.handle);
  // Never truncate a later duplicate Cookie, Origin or CSRF header. Node's
  // total request header byte limit remains in effect.
  if (options.router.options.services) server.maxHeadersCount = 0;
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.once("close", resolve);
      server.listen({ host, port, signal }, () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("Expected a TCP listener"));
          return;
        }
        options.listening(address.port);
      });
      signal.addEventListener("abort", stop, { once: true });
    });
  } finally {
    signal.removeEventListener("abort", stop);
    if (server.listening) stop();
    await requests.drain();
  }
}

function requestHandler({ router, signal, onRequestError }: ListenOptions) {
  // Node can parse pipelined requests before the first decoder's microtask.
  // Keep a socket on the general path until those requests have finished.
  const sockets = new WeakMap<IncomingMessage["socket"], { active: number }>();
  let pending = 0;
  let drained: PromiseWithResolvers<void> | undefined;
  return {
    async handle(request: IncomingMessage, response: ServerResponse) {
      let state = sockets.get(request.socket);
      let lifetime: RequestLifetime | undefined;
      try {
        const match = state?.active
          ? undefined
          : router.resolve(request, signal);
        // Keep complete responses on the incoming turn, before the first wait.
        // Node drains unread requests when a response finishes.
        if (match && "status" in match) return send(response, match);

        if (!state) sockets.set(request.socket, (state = { active: 0 }));
        state.active++;
        pending++;
        lifetime = new RequestLifetime(signal);
        response.once("close", () => lifetime?.close());
        send(response, await router.respond(request, lifetime, match));
      } catch (error) {
        if (!signal.aborted && !lifetime?.aborted)
          fail(
            response,
            router.options.services?.redact
              ? new Error("Request failed")
              : error,
            onRequestError,
          );
        if (!lifetime) request.resume();
      } finally {
        if (lifetime && state) {
          state.active--;
          if (--pending === 0) drained?.resolve();
          if (request.readableDidRead && !request.readableEnded)
            request.resume();
        }
      }
    },
    drain() {
      if (pending) return (drained ??= Promise.withResolvers<void>()).promise;
    },
  };
}

function fail(
  response: ServerResponse<IncomingMessage>,
  error: unknown,
  report?: RequestErrorHandler,
) {
  try {
    if (response.headersSent) response.destroy();
    else send(response, textReply("Internal server error", 500));
    report?.(error, {
      method: response.req.method ?? "",
      path: response.req.url?.split("?")[0] ?? "",
    });
  } catch {
    // An invalid response or a throwing host error callback must not leave
    // the socket open or escape the listener.
    response.destroy();
  }
}

function send(response: ServerResponse<IncomingMessage>, reply: Reply): void {
  if (response.destroyed) return;
  const { status, body, contentType, allow } = reply;
  const headers = ["X-Content-Type-Options", "nosniff"];
  for (const [key, value] of reply.headers ?? []) headers.push(key, value);
  const empty = status === 204 || status === 205 || status === 304;
  if (!empty)
    headers.push(
      "Content-Type",
      contentType,
      "Content-Length",
      String(Buffer.byteLength(body)),
    );
  if (status === 413) headers.push("Connection", "close");
  if (allow) headers.push("Allow", allow);
  response.writeHead(status, headers);
  response.end(empty || response.req.method === "HEAD" ? undefined : body);
}
