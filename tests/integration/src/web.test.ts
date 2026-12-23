import { createSdk, type ServeWebAppOptions } from "@voyd-lang/sdk";
import { expect, it } from "vitest";

// Both builds use the same source. The listener retains the original Wasm
// callbacks and decoder for the entire sequence of independent requests.
const source = `
use pkg::web::all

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

fn users(): Routes -> void
  get("/users/:id") do(req: UserRequest):
    let id = Reader::read(req.params.id)
    json({ id, verbose: req.query.verbose ?? false })

pub fn main(): HttpServer -> void
  let health = "alive"
  serve(port: 3000) do:
    get("/health") do:
      health
    group("/api") do:
      users()
      post("/users/import") do:
        no_content()
    get("/private") do:
      Secrets::read()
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
      expect(app.stats.decoderPreparations).toBe(1);
      expect(await (await get("/health")).text()).toBe("alive");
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
        decoderPreparations: 1,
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
      pause = true;
      const interrupted = get("/api/users/20").then(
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
      expect(await (await get("/api/users/21?verbose=true")).json()).toEqual({
        id: 21,
        verbose: true,
      });
      await app.close();
      expect(signal.aborted).toBe(true);
      expect(await interrupted).toBe(true);
    } finally {
      release.resolve();
      await app.close();
    }
    await app.closed;
  },
);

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
  const app = await start({
    run: { signal: stop.signal },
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
    post("/entries", store)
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
      decoderPreparations: 3,
      callbacks: 2,
      rejections: 5,
    });
  } finally {
    stop.abort();
    await expect(app.closed).rejects.toMatchObject({
      name: "CancelledRunError",
    });
  }
});
