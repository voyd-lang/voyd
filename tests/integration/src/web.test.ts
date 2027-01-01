import { sdk } from "../../sdk.js";
import { readFileSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import {
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createConnection } from "node:net";
import {
  grant,
  type ServeWebAppOptions,
  type ServeWebAppSuccessResult,
} from "@voyd-lang/sdk";
import { browserAuthenticator } from "@voyd-lang/sdk/auth/browser";
import { defineVoydPackageAdapter } from "@voyd-lang/sdk/js-host";
import { expect, it } from "vitest";

const fixture = (name: string) =>
  readFileSync(
    new URL(`../fixtures/web/${name}.voyd`, import.meta.url),
    "utf8",
  );

// Both builds use the same source. The listener retains the original Wasm
// callbacks and decoder for the entire sequence of independent requests.
const source = fixture("routes");

async function start(options: ServeWebAppOptions) {
  const result = await sdk.serveWebApp({ ...options, port: 0 });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

it.each([false, true])(
  "prepares a typed route once and grants only request capabilities (optimize=%s)",
  async (optimize) => {
    const reads: number[] = [];
    const errors: unknown[] = [];
    const suspended = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const unobserved = Promise.withResolvers<() => AbortSignal>();
    const completed: (() => AbortSignal)[] = [];
    let pause = false;
    let secrets = 0;
    const app = await start({
      source,
      optimize,
      exposeOpenApi: true,
      run: {
        grants: [
          grant.handler("voyd.test.startup.read", (control) => {
            secrets++;
            return control.tail("private value");
          }),
        ],
      },
      request: {
        grants: [
          grant.handler(
            "voyd.test.user-reader.read",
            async (control, id: number) => {
              reads.push(id);
              if (id === 300) throw new Error("child read failed");
              if (id === 1001) {
                unobserved.resolve(() => control.signal);
                return new Promise<never>(() => {});
              }
              if (id === 3 || id === 16) completed.push(() => control.signal);
              if (pause) {
                pause = false;
                suspended.resolve(control.signal);
                await release.promise;
              }
              return control.tail(id);
            },
          ),
        ],
      },
      onRequestError: (error) => errors.push(error),
    });
    const get = (path: string) => fetch(app.url + path);
    try {
      await app.ready;
      const typedRoutes = 7;
      expect(app.stats.decoderPreparations).toBe(typedRoutes);
      const health = await observeResponse(app, "/health", optimize);
      expect(await health.text()).toBe("alive");
      await checkPipelinedRequests(app.port);
      // A literal resource cannot fall through to the numeric placeholder.
      expect((await get("/api/users/import")).status).toBe(405);
      expect(
        (await fetch(app.url + "/api/users/import", { method: "POST" })).status,
      ).toBe(204);
      expect(await (await get("/api/users/42")).json()).toEqual({
        id: 42,
        verbose: false,
      });
      expect(await (await get("/api/users/7?verbose=true")).json()).toEqual({
        id: 7,
        verbose: true,
      });
      expect(await (await get("/api/users/-1?verbose=false")).json()).toEqual({
        id: -1,
        verbose: false,
      });
      const before = app.stats.callbacks;
      for (const target of [
        "8?verbose=maybe",
        "9?verbose=true&verbose=false",
        "2147483648",
        "3x",
      ]) {
        expect((await get("/api/users/" + target)).status).toBe(400);
      }
      expect(reads).toEqual([42, 7, -1]);
      expect(app.stats).toEqual({
        callbacks: before,
        decoderPreparations: typedRoutes,
        rejections: 4,
      });

      const document = await (await get("/openapi.json")).json();
      expect(document).toEqual(app.openapi);
      const operation = document.paths["/api/users/{id}"].get;
      expect(operation.parameters).toMatchObject([
        {
          in: "path",
          name: "id",
          required: true,
          schema: { type: "integer", format: "int32" },
        },
        {
          in: "query",
          name: "verbose",
          required: false,
          schema: { type: "boolean" },
        },
      ]);
      expect(
        operation.responses["200"].content["application/json"].schema
          .properties,
      ).toMatchObject({
        id: { type: "integer" },
        verbose: { type: "boolean" },
      });
      const route = app.routes.find((item) => item.path === "/api/users/:id")!;
      expect(route.effects).toHaveLength(1);
      expect(operation["x-voyd-effects"]).toEqual(route.effects);
      expect(
        app.routes.find((item) => item.path === "/health")?.effects,
      ).toEqual([]);

      const requirements = app.result.inspect({ entryName: "main" });
      expect(requirements.operations).toEqual([]);
      expect(
        requirements.request?.operations.map((op) => op.id).sort(),
      ).toEqual(["voyd.test.startup.read", "voyd.test.user-reader.read"]);
      expect((await get("/private")).status).toBe(500);
      expect(secrets).toBe(0);
      expect(errors).toMatchObject([{ name: "UnhandledCapabilityError" }]);
      await expect(app.result.run({ entryName: "main" })).rejects.toMatchObject(
        {
          name: "UnhandledCapabilityError",
        },
      );
      const reply = await get("/remote/3");
      expect(reply.status).toBe(202);
      expect(await reply.text()).toBe('{"second":16,"first":3}');
      expect(completed).toHaveLength(2);
      expect(completed[0]()).toBe(completed[1]());
      expect(completed[0]().aborted).toBe(true);
      expect((await get("/remote/2147483648")).status).toBe(400);
      expect((await get("/remote/-9")).status).toBe(500);
      expect(errors.at(-1)).toMatchObject({
        name: "VoydPanic",
        message: "reading failed",
        span: { start: source.indexOf('panic("reading failed")') },
      });
      expect(reads.slice(3)).toEqual([3, 16, -9]);
      await checkBatch(app);
      expect(reads.slice(6)).toEqual([42, 42, 42, 42]);
      expect(await (await get("/parallel")).json()).toBe(100);
      expect(reads.slice(-2)).toEqual([100, 200]);
      expect((await get("/child_error")).status).toBe(500);
      expect(errors.at(-1)).toMatchObject({ message: "child read failed" });
      pause = true;
      const interrupted = get("/remote/20").then(
        () => false,
        () => true,
      );
      const signal = await Promise.race([
        suspended.promise,
        interrupted.then((): never => {
          throw new Error("Expected a suspended request");
        }),
      ]);
      // Another request can finish the same operation while this one is suspended.
      expect(await (await get("/remote/12")).json()).toEqual({
        second: 25,
        first: 12,
      });
      expect(await (await get("/api/users/21?verbose=true")).json()).toEqual({
        id: 21,
        verbose: true,
      });
      await checkScalarRoutes(app, optimize, errors);
      const never = get("/remote/1001").then(
        () => false,
        () => true,
      );
      const readSignal = await unobserved.promise;
      // Include a client stalled halfway through a POST while the server drains.
      const partial = await partialUpload(app);
      await app.close("test shutdown");
      await partial.closed;
      expect(partial.responseCompleted()).toBe(false);
      expect(await never).toBe(true);
      expect(readSignal().reason).toBe("test shutdown");
      expect(signal.aborted).toBe(true);
      expect(await interrupted).toBe(true);
    } finally {
      release.resolve();
      await app.close();
    }
    await app.closed;
  },
);

async function postChunks(url: string, chunks: Buffer[]) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/example+json; charset=utf-8" },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.once("error", reject);
        res.once("end", () => {
          try {
            resolve({ status: res.statusCode!, body: JSON.parse(body) });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.once("error", reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

function onFirstChunk(port: number, path: string, callback: () => void) {
  const requests = channel("http.server.request.start");
  const observe = (event: unknown) => {
    const { request } = event as { request: IncomingMessage };
    if (request.socket.localPort === port && request.url === path)
      request.once("data", callback);
  };
  requests.subscribe(observe);
  return () => requests.unsubscribe(observe);
}

async function partialUpload(app: ServeWebAppSuccessResult<unknown>) {
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const socket = createConnection(app.port, "127.0.0.1");
  let responseCompleted = false;
  socket.on("data", () => {
    responseCompleted = true;
  });
  socket.on("error", (error) => started.reject(error));
  socket.once("close", () => closed.resolve());
  const unsubscribe = onFirstChunk(app.port, "/batch/1", () =>
    started.resolve(),
  );
  socket.write(
    "POST /batch/1 HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 40\r\n\r\n{",
  );
  await started.promise.finally(unsubscribe);
  return { closed: closed.promise, responseCompleted: () => responseCompleted };
}

async function checkBatch(app: ServeWebAppSuccessResult<unknown>) {
  const post = (body: string) =>
    fetch(app.url + "/batch/42", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  const before = app.stats.callbacks;
  const valid =
    '{"offsets":[-2,5],"rows":[{"active":true,"data":{"n":7}},{"data":{"n":90},"active":false}],"base":1}';
  expect(await (await post(valid)).json()).toEqual({ id: 42, total: 11 });
  expect(
    await (await post('{"rows":[],"base":-1,"offsets":[]}')).json(),
  ).toEqual({ id: 42, total: -1 });
  const compact =
    '{"base":-2147483648,"rows":[{"data":{"n":2147483647},"active":true},{"data":{"n":1},"active":false}],"offsets":[-0,2]}';
  expect(await (await post(compact)).json()).toEqual({ id: 42, total: 1 });
  expect(
    await (await post('{"base":1e2, "rows":[], "offsets":[-2.0,3]} ')).json(),
  ).toEqual({ id: 42, total: 101 });
  const failures = [
    [compact.replace("-0,2", "-00,2"), "Invalid JSON at $.body"],
    [compact.replace("-0,2", "1,"), "Invalid JSON at $.body"],
    [compact + "{}", "Invalid JSON at $.body"],
    [
      compact.replace("true", 'true,"active":false'),
      "Duplicate field in $.body",
    ],
    [
      compact.replace("-2147483648", "-2147483649"),
      "TypeMismatch at $.body.base",
    ],
    [valid.replace('"n":7', '"n":1,"\\u006e":7'), "Duplicate field in $.body"],
    [
      valid.replace('"n":7', '"n":7,"extra":0'),
      "UnknownField at $.body.rows[0].data.extra",
    ],
    [valid.replace('"n":7', ""), "MissingField at $.body.rows[0].data.n"],
    [valid.replace("true", "1"), "TypeMismatch at $.body.rows[0].active"],
    [
      valid.replace("-2,5", "-2,2147483648"),
      "TypeMismatch at $.body.offsets[1]",
    ],
    [valid.replace("[-2,5]", "{}"), "TypeMismatch at $.body.offsets"],
    ["{", "Invalid JSON at $.body"],
  ];
  for (const [body, error] of failures) {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  }
  expect(app.stats.callbacks).toBe(before + 4);
}

async function checkPipelinedRequests(port: number) {
  // The first request needs full percent decoding. A later immediate
  // callback on this socket must not update the shared counter first.
  const first = await pipeline(
    port,
    "GET /%76isits HTTP/1.1\r\nHost: localhost\r\n\r\n",
  );
  expect(first).toEqual(['{"count":1}', '{"count":2}']);
  // An immediate response must allow a subsequent request even when the
  // client sent a body larger than Node's stream high-water mark.
  const body = "x".repeat(131072);
  const next = await pipeline(
    port,
    `GET /visits HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
  );
  expect(next).toEqual(['{"count":3}', '{"count":4}']);
}

async function pipeline(port: number, first: string) {
  const socket = createConnection(port, "127.0.0.1");
  socket.setTimeout(3000, () =>
    socket.destroy(new Error("No pipelined replies")),
  );
  socket.write(
    first +
      "GET /visits HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
  );
  let data = "";
  for await (const chunk of socket) data += chunk;
  return data.match(/\{"count":\d+\}/g);
}

async function observeResponse(
  app: ServeWebAppSuccessResult<unknown>,
  path: string,
  optimize: boolean,
) {
  // A successful closed callback ends the response before Node's first
  // microtask. This observes real dispatch without adding a public SDK knob.
  const requests = channel("http.server.request.start");
  let synchronous: boolean | undefined;
  const observe = (event: unknown) => {
    const { request, response } = event as {
      request: IncomingMessage;
      response: ServerResponse;
    };
    if (request.socket.localPort !== app.port || request.url !== path) return;
    queueMicrotask(() => {
      synchronous = response.writableEnded;
    });
  };
  requests.subscribe(observe);
  const reply = await fetch(app.url + path).finally(() =>
    requests.unsubscribe(observe),
  );
  expect(synchronous).toBe(optimize);
  return reply;
}

async function checkScalarRoutes(
  app: ServeWebAppSuccessResult<unknown>,
  optimize: boolean,
  errors: unknown[],
) {
  const get = (path: string) => fetch(app.url + path);
  const query = "?status=201&enabled=true";
  const path = "/readings/42/-2" + query;
  const expected = '{"last":42,"first":-2,"enabled":true,"offset":13}';
  const reply = await observeResponse(app, path, optimize);
  expect(reply.status).toBe(201);
  expect(reply.headers.get("content-type")).toBe(
    "application/json; charset=utf-8",
  );
  expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await reply.text()).toBe(expected);
  const head = await fetch(app.url + path, { method: "HEAD" });
  expect(head.status).toBe(201);
  expect(head.headers.get("content-length")).toBe(String(expected.length));
  expect(await head.text()).toBe("");
  expect(
    await (await get("/readings/%34%32/-2?enabled=tr%75e&status=201")).text(),
  ).toBe(expected);
  expect(
    await (
      await get("/readings/-2147483648/2147483647?status=200&enabled=false")
    ).json(),
  ).toMatchObject({
    last: -2147483648,
    first: 2147483647,
    enabled: false,
  });
  expect(await (await get("/scale/2?amount=1e%2B2")).json()).toBe(50);
  expect(await (await get("/scale/2?amount=1.5")).json()).toBe(0.75);
  const before = { ...app.stats };
  for (const target of ["/readings/3/4", "/readings/5/6"]) {
    const rejected = await get(target + query);
    expect(rejected.status).toBe(405);
    expect(rejected.headers.get("allow")).toBe("POST");
  }
  const invalid = [
    ["/readings/2147483648/1" + query, "TypeMismatch at $.params.last"],
    ["/readings/1/%2F" + query, "Invalid request target"],
    ["/readings/1/2?status=200&enabled=1", "Invalid bool at $.query.enabled"],
    [path + "&enabled=false", "Duplicate $.query.enabled"],
    [path + "&other=0", "Unexpected query parameter other"],
    [path + "%zz", "Invalid request target"],
    ["/readings/1/2?status=200", "Missing $.query.enabled"],
    ["/scale/2?amount=1e+2", "Invalid f32 at $.query.amount"],
  ];
  for (const [target, error] of invalid) {
    const rejected = await get(target);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error });
  }
  expect(app.stats).toEqual({
    ...before,
    rejections: before.rejections + invalid.length,
  });

  for (const target of [
    "/readings/1/2?status=599&enabled=true",
    "/readings/1/2?status=600&enabled=true",
    "/scale/0?amount=1",
  ]) {
    const failure = await get(target);
    expect(failure.status).toBe(500);
    expect(await failure.text()).toBe("Internal server error");
  }
  expect(errors.slice(-3)).toMatchObject([
    {
      name: "VoydPanic",
      message: "reading unavailable",
      span: { start: source.indexOf('panic("reading unavailable")') },
    },
    { message: "Invalid HTTP response status 600" },
    { name: "VoydDataError", category: "TypeMismatch", path: "$" },
  ]);
  expect(await (await get(path)).text()).toBe(expected);
  expect(app.stats.callbacks).toBe(before.callbacks + 4);
}

it.each([false, true])(
  "renders the selected HTML variant in a union of route responses (optimize=%s)",
  async (optimize) => {
    const app = await start({
      optimize,
      source: fixture("views"),
    });
    const get = (mode: number) => fetch(app.url + "/preview/" + mode);
    try {
      const operation = app.openapi.paths["/preview/{mode}"].get;
      expect(operation.responses["200"].content).toMatchObject({
        "text/html": { schema: { type: "string" } },
        "application/json": {
          schema: { properties: { saved: { type: "boolean" } } },
        },
      });
      expect(operation.responses.default.content).toHaveProperty("text/plain");
      const conflict = await get(0);
      expect(conflict.status).toBe(409);
      expect(await conflict.text()).toBe("Try later");
      const button = await get(1);
      expect(button.headers.get("content-type")).toMatch(/^text\/html/);
      const markup = await button.text();
      expect(markup).toContain(">Save</button>");
      expect(markup).toContain('"$variant":"Save"');
      expect(await (await get(2)).text()).toContain("&lt;done&gt;");
      expect(await (await get(3)).text()).toContain(">Ready</strong>");
      expect(await (await get(4)).json()).toEqual({ saved: true });
      expect(app.stats).toMatchObject({ decoderPreparations: 1, callbacks: 5 });
    } finally {
      await app.close();
    }
  },
);

it("rejects a path mismatch during registration, before listening", async () => {
  const failed = start({
    source: source.replace("/users/:id", "/users/:name"),
  }).then((app) => app.close());
  await expect(failed).rejects.toThrow(/path parameters.*name.*id/i);
});

it("applies the DTO wire contract and body limit before running the handler", async () => {
  const stop = new AbortController();
  const requests = new AbortController();
  const errors: unknown[] = [];
  const app = await start({
    optimize: true,
    run: { signal: stop.signal },
    request: { signal: requests.signal },
    onRequestError: (error) => errors.push(error),
    maxBodyBytes: 96,
    source: fixture("payload"),
  });
  const post = (body: string, contentType = "application/json") =>
    fetch(app.url + "/entries", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    });
  try {
    const payload = {
      sequence: "9223372036854775807",
      data: "AAH/",
      previous: { sequence: "1", data: "" },
    };
    const saved = await post(JSON.stringify(payload));
    expect(saved.status).toBe(201);
    expect(await saved.json()).toEqual(payload);
    const operation = app.openapi.paths["/entries"].post;
    expect(operation.responses.default.content).toEqual(
      operation.requestBody!.content,
    );
    // A reference into the same custom representation must terminate.
    const schema = operation.requestBody!.content["application/json"].schema;
    expect(schema).toEqual({ $ref: "#/components/schemas/Payload" });
    expect(app.openapi.components.schemas.Payload.properties).toMatchObject({
      previous: schema,
    });
    expect((await post('{"sequence":"1","data":"!"}')).status).toBe(400);
    const duplicate = await post(
      '{"sequence":1,"data":"","\\u0064ata":"AAH/"}',
    );
    expect(duplicate.status).toBe(400);
    expect(await duplicate.json()).toMatchObject({
      error: expect.stringContaining("Duplicate"),
    });
    expect((await post('{"sequence":1,"data":"","extra":3}')).status).toBe(400);
    expect((await post("x".repeat(97))).status).toBe(413);
    expect((await post("{}", "text/plain")).status).toBe(415);
    const stream = (...chunks: Buffer[]) =>
      postChunks(app.url + "/entries", chunks);
    const line = Buffer.from('{"sequence":"1","data":"","é":42,"é":3}');
    const middle = line.indexOf("é") + 1;
    expect(
      await stream(line.subarray(0, middle), line.subarray(middle)),
    ).toEqual({
      status: 400,
      body: { error: "Duplicate field in $.body" },
    });
    expect(await stream(Buffer.from([0xc3]), Buffer.from("!"))).toEqual({
      status: 400,
      body: { error: "Invalid JSON at $.body" },
    });
    expect((await stream(Buffer.alloc(60), Buffer.alloc(37))).status).toBe(413);
    const content = Buffer.from(JSON.stringify(payload).padEnd(96));
    expect(await stream(content.subarray(0, 50), content.subarray(50))).toEqual(
      { status: 201, body: payload },
    );
    const wrongMethod = await fetch(app.url + "/entries");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");
    const tags = await fetch(app.url + "/tags?tag=C%2B%2B&tag=Voyd+web", {
      headers: { "X-User": "Ada" },
    });
    expect(await tags.json()).toEqual({
      user: "Ada",
      tags: ["C++", "Voyd web"],
    });
    // Equal structural types still have their own source order and field docs.
    expect(app.openapi.paths["/tags"].get.parameters).toMatchObject([
      { name: "x-user", in: "header" },
      { name: "tag", description: "Match any tag." },
      { name: "limit", required: false },
    ]);
    expect(app.openapi.paths["/recent"].get.parameters).toMatchObject([
      { name: "x-user", in: "header" },
      { name: "limit", required: false },
      { name: "tag", description: "Filter recent activity." },
    ]);
    expect((await fetch(app.url + "/openapi.json")).status).toBe(404);
    expect(app.stats).toEqual({
      decoderPreparations: 4,
      callbacks: 3,
      rejections: 8,
    });
    expect(await (await fetch(app.url + "/healthy")).json()).toBe(true);
    // Revoke during decoding. A malformed body must not mask cancellation.
    const unsubscribe = onFirstChunk(app.port, "/entry", () =>
      requests.abort("request grant revoked"),
    );
    const interrupted = await fetch(app.url + "/entry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"id":',
    }).finally(unsubscribe);
    expect(interrupted.status).toBe(500);
    expect((await fetch(app.url + "/healthy")).status).toBe(500);
    expect(errors).toMatchObject([
      { name: "CancelledRunError", reason: "request grant revoked" },
      { name: "CancelledRunError", reason: "request grant revoked" },
    ]);
    expect(app.stats.callbacks).toBe(4);
  } finally {
    stop.abort();
    await expect(app.closed).rejects.toMatchObject({
      name: "CancelledRunError",
    });
  }
});

it("isolates per-request grants and commits validated fields after successful encoding", async () => {
  const errors: unknown[] = [];
  const paused = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const app = await start({
    source: `
use pkg::web::all

@capability(id: "voyd.test.scope")
trait Scope
  @operation(id: "voyd.test.scope.name")
  fn name(self) -> String

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/view/:id") do(req: { params: { id: String } }):
      let old = cookies::get("theme") ?? "missing"
      let hidden = cookies::get("__Host-voyd-session") ?? "hidden"
      cookies::set("theme", req.params.id)
      headers::set("X-View", "replace")
      let name = Scope::name()
      headers::set("x-view", name)
      headers::append("X-View", "end")
      cookies::remove("legacy", options: cookies::options(path: "/view"))
      json({ name, old, hidden })
    get("/empty") do:
      cookies::set("theme", "light", options: cookies::options(max_age: 90))
      headers::set("x-view", "empty")
      no_content()
    get("/validate") do(req: { query: { value: String } }):
      let a = cookies::set("theme", req.query.value)
      let b = headers::set("X-View", req.query.value)
      let c = cookies::set("__Host-voyd-session", "forged")
      let d = headers::append("Set-Cookie", "forged=yes")
      json({ a, b, c, d })
    get("/go") do(req: { query: { to: String } }):
      cookies::remove("legacy")
      redirect(req.query.to)
    get("/fail") do:
      cookies::set("theme", "bad")
      headers::set("x-view", "bad")
      text("bad", status: 999)
`,
    web: {
      cookies: ["theme", "legacy"],
      headers: ["X-View"],
      redirects: true,
      origin: "https://app.test",
    },
    requestGrants({ method, path, route, params }) {
      if (route !== "/view/:id") return [];
      const id = params.get("id");
      return [
        grant.handler("voyd.test.scope.name", async (control) => {
          if (id === "one") {
            paused.resolve();
            await release.promise;
          }
          return control.tail(method + " " + path);
        }),
      ];
    },
    onRequestError: (error) => errors.push(error),
  });
  try {
    const view = async (id: string, cookie: string, old: string) => {
      const response = await fetch(app.url + "/view/" + id + "?q=secret", {
        headers: { cookie: cookie + "; __Host-voyd-session=secret" },
      });
      const name = "GET /view/" + id;
      expect(await response.json()).toEqual({ name, old, hidden: "hidden" });
      expect(response.headers.get("x-view")).toBe(name + ", end");
      expect(response.headers.getSetCookie()).toEqual([
        "theme=" + id + "; Path=/; Secure; HttpOnly; SameSite=Lax",
        "legacy=; Path=/view; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
      ]);
    };
    const one = view("one", "theme=dark", "dark");
    await Promise.race([paused.promise, one]);
    await view("two", "theme=a; theme=b", "missing");
    release.resolve();
    await one;
    const empty = await fetch(app.url + "/empty");
    expect(empty.status).toBe(204);
    expect(empty.headers.get("x-view")).toBe("empty");
    expect(empty.headers.getSetCookie()).toEqual([
      "theme=light; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=90",
    ]);
    const invalid = await fetch(app.url + "/validate?value=bad%0D%0AX%3Ayes");
    const failure = (kind: string) => ({
      $variant: "Err",
      error: { $variant: kind },
    });
    expect(await invalid.json()).toEqual({
      a: failure("InvalidValue"),
      b: failure("InvalidValue"),
      c: failure("Denied"),
      d: failure("InvalidName"),
    });
    expect(invalid.headers.getSetCookie()).toEqual([]);
    expect(invalid.headers.has("x-view")).toBe(false);
    const go = await fetch(app.url + "/go?to=/ok", { redirect: "manual" });
    expect(go.status).toBe(303);
    expect(go.headers.get("location")).toBe("/ok");
    expect(go.headers.getSetCookie()).toHaveLength(1);
    for (const path of [
      "/fail",
      "/go?to=//evil",
      "/go?to=/%5Cevil",
      "/go?to=/hi%0A",
    ]) {
      const response = await fetch(app.url + path, { redirect: "manual" });
      expect(response.status).toBe(500);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.has("x-view")).toBe(false);
      expect(response.headers.has("location")).toBe(false);
    }
    expect(errors.map(String)).toEqual(Array(4).fill("Error: Request failed"));
    const duplicate = await new Promise<number | undefined>(
      (resolve, reject) => {
        httpRequest(
          app.url + "/empty",
          {
            headers: { "X-Voyd-CSRF": ["1", "1"] },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
          .on("error", reject)
          .end();
      },
    );
    expect(duplicate).toBe(400);
  } finally {
    release.resolve();
    await app.close();
  }
});

it("rejects malformed or reserved web grants before serving", async () => {
  for (const web of [
    null,
    [],
    { cookie: ["theme"] },
    { cookies: null },
    { redirects: 1 },
    { cookies: ["__Host-secret", "__Host-secret"] },
    { credentialCookies: ["__Secure-foo"] },
    { origin: "https://app.test/", credentialCookies: ["session"] },
    { origin: "http://example.com" },
    { origin: "https://app.test", credentialCookies: ["x"], cookies: ["x"] },
    { navigationCookies: ["__Host-flow"] },
    { origin: "https://app.test", navigationCookies: ["ordinary"] },
    {
      origin: "https://app.test",
      navigationCookies: ["__Host-flow"],
      cookies: ["__Host-flow"],
    },
    {
      origin: "https://app.test",
      navigationCookies: ["__Host-flow"],
      credentialCookies: ["__Host-flow"],
    },
    { authorization: 1 },
    { headers: ["Set-Cookie"] },
    { headers: ["X-a", "x-A"] },
    { headers: ["X-Accel-Redirect"] },
    { headers: ["Location"] },
  ]) {
    await expect(
      sdk.serveWebModule({
        wasm: new Uint8Array(),
        web: web as ServeWebAppOptions["web"],
      }),
    ).rejects.toThrow(TypeError);
  }
  await expect(
    start({
      web: { cookies: ["theme"] },
      source: `
use pkg::web::all

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/raw") do(req: { headers: { cookie: String } }):
      req.headers.cookie
`,
    }),
  ).rejects.toThrow(/Reserved request header cookie/);
});

it("keeps client credentials out of static, delegated and per-request server grants", async () => {
  const client = grant.handler("voyd.auth.client.invoke", (control) =>
    control.tail("private"),
  );
  const interfaceId = "tests:web/provider@1";
  const adapter = defineVoydPackageAdapter(
    {
      abiVersion: 1,
      packageName: "tests-web",
      functions: [
        {
          kind: "sync",
          interfaceId,
          functionName: "read",
          capabilities: [],
          params: [],
          result: { kind: "string" },
        },
      ],
    },
    { [interfaceId]: { read: () => "private" } },
  );
  const authenticator = browserAuthenticator();
  for (const entry of [
    client,
    authenticator,
    ...authenticator.operations,
    grant.adapter(adapter, { grants: [client] }),
    grant.adapter(adapter, { grants: [authenticator] }),
  ]) {
    await expect(
      sdk.serveWebModule({
        wasm: new Uint8Array(),
        request: { grants: [entry] },
      }),
    ).rejects.toThrow(/Client-only/);
  }
  const app = await start({
    source: `
use pkg::web::all

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/client") do:
      "public"
`,
    requestGrants: () => [client],
  });
  try {
    expect((await fetch(app.url + "/client")).status).toBe(500);
  } finally {
    await app.close();
  }
});

it("checks client-only declarations at the actual HTTP call site", async () => {
  const interfaceId = "tests:web/provider@1";
  const calls: string[] = [];
  const adapter = defineVoydPackageAdapter(
    {
      abiVersion: 1,
      packageName: "tests-web",
      functions: [
        {
          kind: "async",
          interfaceId,
          functionName: "read",
          capabilities: ["test.device"],
          operations: [
            {
              id: "test.device.read",
              effect: "test.device",
              params: [],
              result: { kind: "string" },
            },
          ],
          params: [],
          result: { kind: "string" },
        },
      ],
    },
    {
      [interfaceId]: {
        read: async () => {
          calls.push("adapter");
          return "private";
        },
      },
    },
  );
  // A linked provider uses the same effect and signature, but does not
  // consume portable ports. An untyped handler has no effect to inspect.
  const grants = [
    grant.external("read", adapter, { capabilities: ["test.device"] }),
    grant.handler("test.device.custom", (control) => {
      calls.push("direct");
      return control.tail("private");
    }),
  ];
  const source = `
use pkg::web::all

@capability(id: "test.device")
trait Device
  @operation(id: "voyd.auth.client.invoke")
  fn invoke(self) -> String

@capability(id: "voyd.auth.authenticator")
trait Custom
  @operation(id: "test.device.custom")
  fn custom(self) -> String

@external(id: "tests:web/provider@1")
pub fn read(): Device -> String

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/adapter") do:
      read()
    get("/direct") do:
      Custom::custom()
`;
  for (const options of [
    { request: { grants } },
    { requestGrants: () => grants },
  ]) {
    const errors: unknown[] = [];
    const app = await start({
      source,
      ...options,
      onRequestError: (error) => errors.push(error),
    });
    try {
      for (const path of ["/adapter", "/direct"])
        expect((await fetch(app.url + path)).status).toBe(500);
      expect(calls).toEqual([]);
      expect(errors).toHaveLength(2);
      for (const error of errors) expect(String(error)).toMatch(/Client-only/);
    } finally {
      await app.close();
    }
  }
});

it("requires the same explicit authorization grant with and without unrelated permissions", async () => {
  const source = fixture("credentials");
  for (const web of [undefined, { redirects: true }, { headers: ["x-view"] }]) {
    await expect(start({ web, source })).rejects.toThrow(
      /Reserved request header authorization/i,
    );
  }
  const app = await start({
    web: { redirects: true, authorization: true },
    source,
  });
  try {
    const response = await fetch(app.url + "/header", {
      headers: { Authorization: "Bearer x" },
    });
    expect(await response.json()).toEqual({
      header: "Bearer x",
      operation: "Bearer x",
    });
    const duplicate = await new Promise<number | undefined>(
      (resolve, reject) => {
        httpRequest(
          app.url + "/header",
          {
            headers: { Authorization: ["Bearer x", "Bearer y"] },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        )
          .on("error", reject)
          .end();
      },
    );
    expect(duplicate).toBe(400);
  } finally {
    await app.close();
  }
});
