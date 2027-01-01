import type { IncomingMessage } from "node:http";
import type {
  Closure,
  Context,
  Primitive,
  Primitives,
  RequestGrants,
  RequestLifetime,
  RequestScope,
  Site,
  Span,
} from "@voyd-lang/js-host";
import { prepareRequest } from "./decoder.js";
import { Rejection, type BodyInput, type RequestInput } from "./request.js";
import { joinRoute, parseTarget, plainSegments, routePattern } from "./path.js";
import {
  clientPath,
  jsonReply,
  prepareResponse,
  textReply,
  type Reply,
} from "./response.js";
import {
  prepareRequestRoute,
  prepareScalarRoute,
  type RequestRoute,
  type ScalarRoute,
} from "./scalar-route.js";
import { OpenApi } from "./schema.js";
import type { requestServices } from "./scope.js";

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
type RequestMatch = { segments: string[]; run: RequestRoute };
type Handler = {
  prepared?: RequestRoute;
  run: (input: RequestInput, grants: RequestGrants) => Reply | Promise<Reply>;
};
type Resource = {
  path: string;
  pattern: ReturnType<typeof routePattern>;
  handlers: Map<string, Handler>;
  immediate?: {
    scalar?: ScalarRoute;
    run(input: RequestInput): Reply;
  };
};
type ResourceGroup = {
  all: Map<string, Resource>;
  dynamic: Resource[];
};
type Options = {
  maxBodyBytes: number;
  request?: RequestGrants;
  services?: ReturnType<typeof requestServices>;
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
  readonly #byDepth = new Map<number, ResourceGroup>();
  #hasPreparedRoutes = false;
  #prefix = "/";
  #registering = false;
  constructor(readonly options: Options) {}

  dispose() {
    // Release the closures and their Wasm instance. Route metadata remains
    // available to callers after the server closes.
    this.#byDepth.clear();
    this.#hasPreparedRoutes = false;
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
    for (const { dynamic } of this.#byDepth.values())
      dynamic.sort((a, b) => a.pattern.names.size - b.pattern.names.size);
    if (this.options.exposeOpenApi) {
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

  /** Match plain targets once. Closed readers may finish now, while routes
   * with effects or bodies require a lifetime before they can start. */
  resolve(
    request: IncomingMessage,
    signal: AbortSignal,
  ): Reply | RequestMatch | undefined {
    if (
      !this.#hasPreparedRoutes ||
      signal.aborted ||
      this.options.request?.signal?.aborted
    )
      return;
    const target = request.url ?? "/";
    const queryAt = target.indexOf("?");
    const path = queryAt === -1 ? target : target.slice(0, queryAt);
    const segments = plainSegments(path);
    if (!segments) return;
    const resource = this.#match(path, segments);
    if (!resource) return;
    const method = request.method === "HEAD" ? "GET" : request.method;
    if (method !== "GET" || !resource.immediate) {
      const run = resource.handlers.get(method ?? "")?.prepared;
      if (run) return { segments, run };
      return;
    }
    const { scalar, run } = resource.immediate;
    if (scalar) return scalar(segments, target, queryAt);
    try {
      const { query } = requestTarget(request);
      return run({
        request,
        query,
        params: resource.pattern.params(segments),
        maxBodyBytes: this.options.maxBodyBytes,
      });
    } catch (error) {
      return this.#reject(error);
    }
  }

  async respond(
    request: IncomingMessage,
    lifetime: RequestLifetime,
    match?: RequestMatch,
  ): Promise<Reply> {
    try {
      const input: BodyInput = {
        request,
        maxBodyBytes: this.options.maxBodyBytes,
      };
      const scope: RequestScope = {
        grants: { ...this.options.request },
        lifetime,
      };
      if (match) {
        const reply = await match.run({
          segments: match.segments,
          input,
          scope,
        });
        if (reply) return reply;
      }
      return await this.#dispatch(input, scope);
    } catch (error) {
      return this.#reject(error);
    }
  }

  #reject(error: unknown) {
    if (!(error instanceof Rejection)) throw error;
    this.stats.rejections++;
    return jsonReply({ error: error.message }, error.status);
  }

  #dispatch(input: BodyInput, { grants, lifetime }: RequestScope) {
    const { request } = input;
    const { segments, query } = requestTarget(request);
    const path = "/" + segments.join("/");
    const method = request.method === "HEAD" ? "GET" : request.method;
    const matched = this.#match(path, segments);
    if (!matched) return textReply("Not found", 404);
    const { handlers, pattern } = matched;
    const handle = handlers.get(method ?? "");
    if (!handle) {
      const allowed = [...handlers.keys()];
      if (handlers.has("GET")) allowed.push("HEAD");
      return {
        ...textReply("Method not allowed", 405),
        allow: allowed.join(", "),
      };
    }
    const signal = grants.signal
      ? AbortSignal.any([grants.signal, lifetime.signal])
      : lifetime.signal;
    const params = pattern.params(segments);
    const scoped = this.options.services?.bind({
      request,
      route: matched.path,
      params,
      signal,
      policy: grants.policy,
    });
    const reply = handle.run(
      { ...input, query, params },
      { ...grants, signal, policy: scoped?.policy ?? grants.policy },
    );
    if (!scoped) return reply;
    return Promise.resolve(reply).then((value) => {
      signal.throwIfAborted();
      return scoped.metadata.finish(value);
    });
  }

  #match(path: string, segments: string[]) {
    const group = this.#byDepth.get(segments.length);
    if (!group) return;
    const { all, dynamic } = group;
    // A literal resource wins over a placeholder, even if its method differs.
    // Avoid hashing arbitrary paths at depths with no literal resources.
    if (all.size !== dynamic.length) {
      const fixed = all.get(path);
      if (fixed && !fixed.pattern.names.size) return fixed;
    }
    for (const resource of dynamic) {
      if (resource.pattern.matches(segments)) return resource;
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
    const resource = this.#resource(path, method);
    const { pattern, handlers } = resource;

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
    if (this.options.services) {
      for (const parameter of request.parameters) {
        if (parameter.in === "header")
          this.options.services.checkHeader(parameter.name);
      }
    }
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
    const { readSync } = request;
    const { encodeSync, jsonPayload } = response;
    // Scoped providers need a matched request and a cancellation lifetime
    // even when the handler itself is a closed scalar reader.
    if (!this.options.services && method === "GET" && readSync && encodeSync) {
      const callback = ctx.prepareCallback?.(handler);
      if (callback) {
        this.#hasPreparedRoutes = true;
        resource.immediate = {
          scalar:
            callback.scalar && jsonPayload
              ? prepareScalarRoute({
                  callback: callback.scalar,
                  request: request.plan,
                  payload: jsonPayload,
                  positions: pattern.positions,
                  stats: this.stats,
                })
              : undefined,
          run: (input) => {
            const args = readSync(input);
            this.stats.callbacks++;
            return encodeSync(callback.invoke(args));
          },
        };
      }
    }
    // The request task owns custom DTO conversions as well as the body.
    // Startup adapters and locally installed handlers stay out of all three.
    const callback =
      !this.options.services &&
      jsonPayload &&
      (method !== "GET" || !resource.immediate) &&
      ctx.prepareRequestCallback?.(handler);
    const prepared =
      callback && jsonPayload
        ? prepareRequestRoute({
            callback,
            request: request.plan,
            payload: jsonPayload,
            positions: pattern.positions,
            stats: this.stats,
          })
        : undefined;
    if (prepared) this.#hasPreparedRoutes = true;
    handlers.set(method, {
      prepared,
      run: (input, grants) =>
        ctx.withRequest!(grants, async (execution) => {
          const values = await request.decode(execution, input);
          execution.signal?.throwIfAborted();
          this.stats.callbacks++;
          const value = await execution.invoke(handler, values);
          return response.encode(execution, value);
        }),
    });
  }

  #asset(path: string, reply: Reply) {
    this.#resource(path, "GET").handlers.set("GET", { run: () => reply });
  }

  #resource(path: string, method: string): Resource {
    const pattern = routePattern(path);
    let group = this.#byDepth.get(pattern.depth);
    if (!group) {
      group = { all: new Map(), dynamic: [] };
      this.#byDepth.set(pattern.depth, group);
    }
    const other = group.all.get(pattern.key);
    if (other) {
      if (other.handlers.has(method))
        throw new Error("Duplicate " + method + " route " + path);
      if (other.path !== path)
        throw new Error("Conflicting parameter names for " + path);
      return other;
    }
    const resource = { path, pattern, handlers: new Map<string, Handler>() };
    group.all.set(pattern.key, resource);
    if (pattern.names.size) group.dynamic.push(resource);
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
