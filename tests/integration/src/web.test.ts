import { channel } from "node:diagnostics_channel";
import {
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createConnection } from "node:net";
import {
  createSdk,
  type ServeWebAppOptions,
  type ServeWebAppSuccessResult,
} from "@voyd-lang/sdk";
import { expect, it } from "vitest";

// Both builds use the same source. The listener retains the original Wasm
// callbacks and decoder for the entire sequence of independent requests.
const source = `
use pkg::web::all
use std::task

@effect(id: "voyd.test.user-reader")
trait Reader
  @operation(id: "voyd.test.user-reader.read")
  fn read(self, id: i32) -> i32

@effect(id: "voyd.test.startup")
trait Secrets
  @operation(id: "voyd.test.startup.read")
  fn read(self) -> String

type UserRequest = {
  params: { id: i32 },
  query: { verbose?: bool }
}

type Inspect = {
  params: { first: i32, last: i32 },
  query: { status: i32, enabled: bool }
}
type Batch = {
  params: { id: i32 },
  body: { base: i32, rows: Array<{ data: { n: i32 }, active: bool }>, offsets: Array<i32> }
}
object Sample { pub last: i32, pub first: i32, pub enabled: bool, pub offset: i32 }

fn users(): Routes -> void
  get("/users/:id") do(req: UserRequest):
    let id = Reader::read(req.params.id)
    json({ id, verbose: req.query.verbose ?? false })

pub fn main(): HttpServer -> void
  let health = "alive"
  let offset = 13
  let adjust = (value: i32) => value + offset
  let visits = Ref(0)
  serve(port: 3000) do:
    get("/health") do:
      health
    get("/visits") do:
      visits.update() do(~count):
        count += 1
      json({ count: visits.get() })
    group("/api") do:
      users()
      post("/users/import") do:
        no_content()
    get("/private") do:
      Secrets::read()
    get("/readings/:last/:first") do(req: Inspect):
      if req.query.status == 599:
        panic("reading unavailable")
      let sample = Sample { last: req.params.last, first: req.params.first, enabled: req.query.enabled, offset: adjust(0) }
      json(sample, status: req.query.status)
    post("/readings/3/4") do:
      no_content()
    post("/readings/5/:id") do(req: { params: { id: i32 } }):
      json(req.params.id)
    get("/scale/:by") do(req: { params: { by: f32 }, query: { amount: f32 } }):
      json(req.query.amount / req.params.by)
    get("/parallel") do:
      let child = task::spawn(() => Reader::read(100))
      task::detach(() => Reader::read(200))
      let answer = child.await().match
        Ok { value }: value
        else: -1
      json(answer)
    get("/child_error") do:
      task::spawn(() => Reader::read(300))
      json(1)
    get("/remote/:id") do(req: { params: { id: i32 } }):
      let first = Reader::read(req.params.id)
      if first < 0:
        panic("reading failed")
      let second = Reader::read(first + offset)
      json({ second, first }, status: 202)
    post("/batch/:id") do(req: Batch):
      let id = Reader::read(req.params.id)
      var total = req.body.base
      for row in req.body.rows:
        if row.active:
          total += row.data.n
      for delta in req.body.offsets:
        total += delta
      json({ id, total })
`;

const sdk = createSdk();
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
      run: {
        handlers: {
          "voyd.test.startup.read": (control) => {
            secrets++;
            return control.tail("private value");
          },
        },
      },
      request: {
        handlers: {
          "voyd.test.user-reader.read": async (control, id: number) => {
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
        },
      },
      onRequestError: (error) => errors.push(error),
    });
    const get = (path: string) => fetch(app.url + path);
    try {
      await app.ready;
      expect(app.stats.decoderPreparations).toBe(6);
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
        decoderPreparations: 6,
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

async function partialUpload(app: ServeWebAppSuccessResult) {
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

async function checkBatch(app: ServeWebAppSuccessResult) {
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
  app: ServeWebAppSuccessResult,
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
  app: ServeWebAppSuccessResult,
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
      source: `use pkg::web::all
use std::vx::all

union Action
  Save
  Cancel

type Preview = Response | Html<Action> | Json<{ saved: bool }>

fn page(mode: i32) -> Preview
  if
    mode == 0: text("Try later", status: 409)
    mode == 1: <button on_click={Action::Save {}}>Save</button>
    mode == 2: Html::Text<Action> { value: "<done>" }
    mode == 3: fragment<Action>([<strong>Ready</strong>])
    else: json({ saved: true })

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/preview/:mode") do(req: { params: { mode: i32 } }):
      page(req.params.mode)`,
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
    exposeOpenApi: false,
    source: `
use pkg::web::all
use std::data::{ CustomDto, CustomDtoError }

object Payload { sequence: i64, data: Bytes, previous?: Payload }
type Wire = { sequence: i64, data: Bytes, previous?: Payload }

impl CustomDto<Payload, Wire> for Payload
  fn write(value: Payload) -> Wire
    { sequence: value.sequence, data: value.data, previous: value.previous }

  fn read(value: Wire) -> Result<Payload, CustomDtoError>
    let payload = Payload { sequence: value.sequence, data: value.data, previous: value.previous }
    Ok { value: payload }

type Entry = { body: Payload }

type ByTag = {
  /// Match any tag.
  tag: Array<String>,
  limit?: i32
}

type Recent = {
  limit?: i32,
  /// Filter recent activity.
  tag: Array<String>
}

fn store(request: Entry) -> Json<Payload>
  json(request.body, status: 201)

pub fn main(): HttpServer -> void
  serve(port: 0) do:
    get("/healthy") do:
      json(true)
    post("/entries", store)
    post("/entry") do(req: { body: { id: i32 } }):
      json(req.body.id)
    get("/tags") do(req: { headers: { x_user: String }, query: ByTag }):
      json({ user: req.headers.x_user, tags: req.query.tag })
    get("/recent") do(req: { headers: { x_user: String }, query: Recent }):
      json(req.query.tag)
`,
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
