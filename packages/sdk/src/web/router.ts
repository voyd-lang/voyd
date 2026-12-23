import type { IncomingMessage } from "node:http";
import type {
  Closure,
  Context,
  Primitive,
  Primitives,
  RequestGrants,
  Site,
  Span,
} from "@voyd-lang/js-host";
import { prepareRequest, Rejection, type RequestInput } from "./decoder.js";
import { joinRoute, parseTarget, routePattern } from "./path.js";
import {
  clientPath,
  jsonReply,
  prepareResponse,
  textReply,
  type Reply,
} from "./response.js";
import { OpenApi } from "./schema.js";

export type WebRoute = {
  method: string;
  path: string;
  requestType?: string;
  responseType: string;
  span: Span;
  /** Capability types required by this handler, separate from registration. */
  effects: readonly string[];
};
export type WebStats = {
  decoderPreparations: number;
  callbacks: number;
  rejections: number;
};
type Handler = (
  input: RequestInput,
  grants: RequestGrants,
) => Reply | Promise<Reply>;
type Resource = {
  path: string;
  pattern: ReturnType<typeof routePattern>;
  handlers: Map<string, Handler>;
};
type Options = {
  maxBodyBytes: number;
  request?: RequestGrants;
  client?: string | Uint8Array;
  exposeOpenApi?: boolean;
};

const docsPath = "/openapi.json";
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** One registry per listener. Registration completes before any port is bound. */
export class Router {
  readonly stats: WebStats = {
    decoderPreparations: 0,
    callbacks: 0,
    rejections: 0,
  };
  readonly api = new OpenApi();
  readonly routes: WebRoute[] = [];
  readonly #resources = new Map<string, Resource>();
  readonly #dynamic: Resource[] = [];
  #prefix = "/";
  #registering = false;
  constructor(readonly options: Options) {}

  dispose() {
    // Release the closures and their Wasm instance. Route metadata remains
    // available to callers after the server closes.
    this.#resources.clear();
    this.#dynamic.length = 0;
  }

  primitives(): Primitives {
    const route =
      (method: string): Primitive =>
      (ctx, site, [path, handler]) =>
        this.#add({ ctx, site, method, handler, path });
    return {
      web_group: (ctx, _site, [prefix, register]) =>
        this.#group(ctx, prefix, register),
      ...Object.fromEntries(
        methods.map((method) => ["web_" + method.toLowerCase(), route(method)]),
      ),
    };
  }

  async register(ctx: Context, register: Closure) {
    if (!ctx.withRequest)
      throw new Error("This host does not support serving requests");
    this.#registering = true;
    try {
      await ctx.invoke(register, []);
    } finally {
      this.#registering = false;
    }
    this.#dynamic.sort((a, b) => a.pattern.names.size - b.pattern.names.size);
    if (this.options.exposeOpenApi !== false) {
      this.#asset(docsPath, jsonReply(this.api.document));
    }
    if (this.options.client !== undefined) {
      this.#asset(clientPath, {
        status: 200,
        body: this.options.client,
        contentType: "text/javascript; charset=utf-8",
      });
    }
  }

  async respond(request: IncomingMessage, signal: AbortSignal): Promise<Reply> {
    try {
      return await this.#dispatch(request, signal);
    } catch (error) {
      if (!(error instanceof Rejection)) throw error;
      this.stats.rejections++;
      return jsonReply({ error: error.message }, error.status);
    }
  }

  async #dispatch(
    request: IncomingMessage,
    signal: AbortSignal,
  ): Promise<Reply> {
    const { segments, query } = requestTarget(request);
    const path = "/" + segments.join("/");
    const method = request.method === "HEAD" ? "GET" : request.method;
    const matched = this.#match(path, segments);
    if (!matched) return textReply("Not found", 404);
    const { handlers, params } = matched;
    const handle = handlers.get(method ?? "");
    if (!handle) {
      const allowed = [...handlers.keys()];
      if (handlers.has("GET")) allowed.push("HEAD");
      return {
        ...textReply("Method not allowed", 405),
        allow: allowed.join(", "),
      };
    }
    const { request: grants, maxBodyBytes } = this.options;
    return handle(
      { request, query, params, maxBodyBytes },
      {
        ...grants,
        signal: grants?.signal
          ? AbortSignal.any([grants.signal, signal])
          : signal,
      },
    );
  }

  #match(path: string, segments: string[]) {
    // A literal resource wins over a placeholder, even if its method differs.
    const fixed = this.#resources.get(path);
    if (fixed && !fixed.pattern.names.size) {
      return { handlers: fixed.handlers, params: new Map<string, string>() };
    }
    for (const { pattern, handlers } of this.#dynamic) {
      const params = pattern.match(segments);
      if (params) return { handlers, params };
    }
  }

  async #group(ctx: Context, prefix: string, register: Closure) {
    this.#checkActive();
    const parent = this.#prefix;
    const next = joinRoute(parent, prefix);
    routePattern(next);
    this.#prefix = next;
    try {
      await ctx.invoke(register, []);
    } finally {
      this.#prefix = parent;
    }
  }

  #add({
    ctx,
    method,
    handler,
    path: suffix,
    site,
  }: {
    ctx: Context;
    site: Site;
    method: string;
    handler: Closure;
    path: string;
  }): void {
    this.#checkActive();
    const path = joinRoute(this.#prefix, suffix);
    const { pattern, handlers } = this.#resource(path, method);

    const signature = ctx.artifact.functions[handler.target];
    const args = signature.params.slice(handler.captures.length);
    if (args.length > 1)
      throw new Error("Expected at most one request parameter");
    // Signature IDs are canonical. The route's type arguments additionally
    // preserve each declaration's field order, aliases and documentation.
    const shapes = site.types;
    if (!shapes || shapes.length !== args.length + 1)
      throw new Error("Missing request or response metadata for " + path);
    const requestType = args[0];
    const responseType = signature.result;
    const effects = [...signature.effects];
    this.routes.push({
      method,
      path,
      requestType,
      responseType,
      effects,
      span: site.span,
    });
    const api = this.api;
    const request = prepareRequest({
      ctx,
      type: requestType ? shapes[0] : undefined,
      pathNames: pattern.names,
      api,
      method,
      stats: this.stats,
    });
    const response = prepareResponse({
      ctx,
      shape: shapes[args.length],
      api,
      client: this.options.client !== undefined,
    });
    const entry = (api.document.paths[pattern.openapi] ??= {});
    entry[method.toLowerCase()] = {
      parameters: request.parameters,
      ...(request.requestBody && { requestBody: request.requestBody }),
      responses: response.responses,
      "x-voyd-effects": effects,
    };
    // The request task owns custom DTO conversions as well as the body.
    // Startup adapters and locally installed handlers stay out of all three.
    handlers.set(method, (input, grants) =>
      ctx.withRequest!(grants, async (execution) => {
        const values = await request.decode(execution, input);
        execution.signal?.throwIfAborted();
        this.stats.callbacks++;
        const value = await execution.invoke(handler, values);
        return response.encode(execution, value);
      }),
    );
  }

  #asset(path: string, reply: Reply) {
    this.#resource(path, "GET").handlers.set("GET", () => reply);
  }

  #resource(path: string, method: string): Resource {
    const pattern = routePattern(path);
    const other = this.#resources.get(pattern.key);
    if (other) {
      if (other.handlers.has(method))
        throw new Error("Duplicate " + method + " route " + path);
      if (other.path !== path)
        throw new Error("Conflicting parameter names for " + path);
      return other;
    }
    const resource = { path, pattern, handlers: new Map<string, Handler>() };
    this.#resources.set(pattern.key, resource);
    if (pattern.names.size) this.#dynamic.push(resource);
    return resource;
  }

  #checkActive(): void {
    if (!this.#registering)
      throw new Error("Routes must be registered inside serve");
  }
}

function requestTarget(request: IncomingMessage) {
  try {
    return parseTarget(request.url ?? "/");
  } catch (error) {
    if (error instanceof URIError)
      throw new Rejection(400, "Invalid request target");
    throw error;
  }
}
