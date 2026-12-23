import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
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
  const { signal, host, port, router } = options;
  signal.throwIfAborted();
  const active = new Set<Promise<void>>();
  const server = createServer((request, response) => {
    const client = new AbortController();
    response.once("close", () => client.abort());
    const requestSignal = AbortSignal.any([signal, client.signal]);
    const done = router
      .respond(request, requestSignal)
      .then((reply) => send(response, reply))
      .catch((error) => {
        if (requestSignal.aborted) return;
        if (response.headersSent) response.destroy();
        else send(response, textReply("Internal server error", 500));
        options.onRequestError?.(error, {
          method: request.method ?? "",
          path: request.url?.split("?")[0] ?? "",
        });
      })
      .finally(() => {
        request.resume();
        active.delete(done);
      });
    active.add(done);
    // An invalid response header or a throwing host error callback cannot
    // reject the registration computation or leave the socket open.
    done.catch(() => response.destroy());
  });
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
    await Promise.allSettled(active);
  }
}

function send(response: ServerResponse<IncomingMessage>, reply: Reply): void {
  if (response.destroyed) return;
  const { status, body, contentType, allow } = reply;
  response.statusCode = status;
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (status === 413) response.setHeader("Connection", "close");
  if (allow) response.setHeader("Allow", allow);
  if (status === 204 || status === 205 || status === 304) {
    response.end();
    return;
  }
  response.setHeader("Content-Type", contentType);
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(response.req.method === "HEAD" ? undefined : body);
}
