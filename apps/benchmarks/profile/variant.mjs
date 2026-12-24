// Diagnostic variants only. The benchmark never chooses these as language
// targets. Keep the SDK router for everything outside the two GET schemas.
import { RequestLifetime } from "@voyd-lang/js-host";
import { createServer } from "node:http";
import { listen } from "../../../packages/sdk/dist/web/listener.js";
import { Invocation } from "../../../packages/js-host/dist/runtime/machine.js";
import { withRoutes } from "./fixture.mjs";
import { specialize } from "./codec.mjs";

const variant = process.argv[2];
const modes = [
  "control",
  "noopt",
  "packed",
  "pure",
  "bridge",
  "bridge-pure",
  "dto",
  "codec",
  "both",
  "direct",
  "direct-packed",
];
if (!modes.includes(variant)) throw Error("Expected " + modes.join(", "));
await withRoutes(serve, {
  optimize: variant !== "noopt",
  packed: variant.endsWith("packed"),
});

async function serve({ ctx, routes, router }) {
  // These ablations exercise the generic SDK path. The stock "voyd" target
  // runs the production listener with automatic callback preparation intact.
  router.tryRespondSync = () => undefined;
  const signal = AbortSignal.any([ctx.signal, new AbortController().signal]);
  const listening = (port) => console.log("READY", port);
  if (["pure", "both", "bridge-pure"].includes(variant)) {
    // The listener already combines shutdown and disconnect. These closed
    // handlers and DTOs cannot spawn children, suspend or use adapters.
    ctx.withRequest = async ({ signal }, work) => {
      const value = await work(
        new Invocation(ctx.machine, {
          grants: {},
          task: { signal, cancellation: signal },
          sync: false,
        }),
      );
      signal.throwIfAborted();
      return value;
    };
  }
  if (variant === "bridge" || variant === "bridge-pure") {
    // Keep the SDK path matcher, readers, both DTO conversions and JSON policy.
    // Redirect only the two closed callbacks to a schema-specific bridge.
    const products = await specialize(routes.products, false);
    const quotes = await specialize(routes.quotes, true);
    const withRequest = ctx.withRequest.bind(ctx);
    function invoke(fn, args) {
      this.signal.throwIfAborted();
      if (fn === routes.products.fn) return products.typed(args[0]);
      if (fn === routes.quotes.fn) return quotes.typed(args[0]);
      throw Error("Unexpected callback in numeric workload");
    }
    ctx.withRequest = (grants, work) =>
      withRequest(grants, (execution) => {
        execution.invoke = invoke;
        return work(execution);
      });
  }
  if (["dto", "codec", "both", "direct", "direct-packed"].includes(variant)) {
    const dispatch = await numericRoutes(routes);
    if (variant.startsWith("direct"))
      return direct({ dispatch, router, signal, listening });
    const generic = router.respond.bind(router);
    router.respond = (request, lifetime) => {
      const args = match(request);
      if (!args) return generic(request, lifetime);
      return ctx.withRequest({ signal: lifetime.signal }, async (execution) => {
        execution.signal.throwIfAborted();
        return dispatch(args);
      });
    };
  }
  return listen({
    host: "127.0.0.1",
    port: 0,
    router,
    signal,
    listening,
    onRequestError: console.error,
  });
}

// Restrict the prototype to canonical inputs. Preserve general routing and
// checked decoding for escaped, malformed, repeated or reordered parameters.
function match(request) {
  if (request.method !== "GET") return;
  const route =
    /^\/api\/(?:products\/(0|[1-9]\d{0,5})|quotes\/(0|[1-9]\d{0,5})\?zone=(\d)&member=(true|false))$/.exec(
      request.url,
    );
  return route;
}

async function numericRoutes(routes) {
  const products = await specialize(routes.products, false);
  const quotes = await specialize(routes.quotes, true);
  const method = variant === "dto" ? "generic" : "invoke";
  return ([, product, id, zone, member]) => {
    const { value, status } =
      product !== undefined
        ? products[method](Number(product))
        : quotes[method](Number(id), Number(zone), member === "true");
    return {
      status,
      body: JSON.stringify(value),
      contentType: "application/json; charset=utf-8",
    };
  };
}

// Upper bound for a synchronous Node listener. Preserve the SDK response
// headers and error path for ordinary rejected requests on this workload.
function direct({ dispatch, router, signal, listening }) {
  const server = createServer((request, response) => {
    const send = ({ status, contentType, body, allow }) => {
      response.statusCode = status;
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Type", contentType);
      response.setHeader("Content-Length", Buffer.byteLength(body));
      if (allow) response.setHeader("Allow", allow);
      response.end(request.method === "HEAD" ? undefined : body);
    };
    const args = match(request);
    if (args) {
      send(dispatch(args));
      return;
    }
    router
      .respond(request, new RequestLifetime(signal))
      .then(send)
      .catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1", () => listening(server.address().port));
  return new Promise((resolve) => {
    server.once("close", resolve);
  });
}
