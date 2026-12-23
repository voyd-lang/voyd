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
  /** Operations required when executing this handler, separate from registration. */
  effects: readonly string[];
};
export type WebStats = {
  decoderPreparations: number;
  callbacks: number;
  rejections: number;
};
type Endpoint = {
  info: WebRoute;
  pattern: ReturnType<typeof routePattern>;
  handle(input: RequestInput, grants: RequestGrants): Promise<Reply>;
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
  readonly #endpoints: Endpoint[] = [];
  #prefix = "/";
  #registering = false;
  #docs?: Reply;
  constructor(readonly options: Options) {}

  get routes(): WebRoute[] {
    return this.#endpoints.map(({ info }) => info);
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
    if (!ctx.invokeRequest)
      throw new Error("This host does not support serving requests");
    this.#registering = true;
    try {
      await ctx.invoke(register, []);
    } finally {
      this.#registering = false;
    }
    // Prefer literal routes over placeholder routes regardless of registration order.
    this.#endpoints.sort((a, b) => a.pattern.names.size - b.pattern.names.size);
    if (this.options.exposeOpenApi !== false)
      this.#docs = jsonReply(this.api.document);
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
    if (method === "GET") {
      if (path === docsPath && this.#docs) return this.#docs;
      if (path === clientPath && this.options.client !== undefined) {
        return {
          status: 200,
          body: this.options.client,
          contentType: "text/javascript; charset=utf-8",
        };
      }
    }
    const allowed: string[] = [];
    for (const endpoint of this.#endpoints) {
      const params = endpoint.pattern.match(segments);
      if (!params) continue;
      if (endpoint.info.method !== method) {
        allowed.push(endpoint.info.method);
        continue;
      }
      const { request: grants, maxBodyBytes } = this.options;
      return endpoint.handle(
        { request, query, params, maxBodyBytes },
        {
          ...grants,
          signal: grants?.signal
            ? AbortSignal.any([grants.signal, signal])
            : signal,
        },
      );
    }
    if (!allowed.length) return textReply("Not found", 404);
    if (allowed.includes("GET")) allowed.push("HEAD");
    return {
      ...textReply("Method not allowed", 405),
      allow: allowed.join(", "),
    };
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
    const pattern = routePattern(path);
    const docsCollision =
      this.options.exposeOpenApi !== false && path === docsPath;
    const clientCollision =
      this.options.client !== undefined && path === clientPath;
    if (method === "GET" && (docsCollision || clientCollision)) {
      throw new Error("Reserved GET route " + path);
    }
    for (const other of this.#endpoints) {
      if (other.pattern.pattern !== pattern.pattern) continue;
      if (other.info.method === method)
        throw new Error("Duplicate " + method + " route " + path);
      if (other.info.path !== path)
        throw new Error("Conflicting parameter names for " + path);
    }

    const signature = ctx.artifact.functions[handler.target];
    const args = signature.params.slice(handler.captures.length);
    if (args.length > 1)
      throw new Error("Expected at most one request parameter");
    const requestType = args[0];
    const responseType = signature.result;
    const effects = [...signature.effects];
    const info = {
      method,
      path,
      requestType,
      responseType,
      effects,
      span: site.span,
    };
    const api = this.api;
    const request = prepareRequest({
      ctx,
      type: requestType,
      pathNames: pattern.names,
      api,
      method,
    });
    if (requestType) this.stats.decoderPreparations++;
    const response = prepareResponse({
      ctx,
      type: responseType,
      api,
      client: this.options.client !== undefined,
    });
    const entry = (api.document.paths[pattern.openapi] ??= {});
    entry[method.toLowerCase()] = {
      parameters: request.parameters,
      requestBody: request.requestBody,
      responses: response.responses,
      "x-voyd-effects": effects,
    };
    this.#endpoints.push({
      info,
      pattern,
      handle: async (input, grants) => {
        const values = await request.decode(input);
        grants.signal?.throwIfAborted();
        this.stats.callbacks++;
        const value = await ctx.invokeRequest!(handler, values, grants);
        return response.encode(value);
      },
    });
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
