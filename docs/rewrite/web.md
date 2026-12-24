# Serving a Voyd application

The [web package](../../packages/web/src/pkg.voyd) exports ordinary functions. A route can live in its own module and can capture values in a closure.

```voyd
use pkg::web::all

type UserRequest = {
  params: { id: i32 },
  query: { verbose?: bool }
}

fn users(): Routes -> void
  get("/users/:id") do(req: UserRequest):
    json({ id: req.params.id, verbose: req.query.verbose ?? false })

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/health") do:
      "ok"
    group("/api") do:
      users()
```

Save as `src/main.voyd` and use `voyd serve src`. From a checkout, use `node apps/cli/bin/vt.js serve src`. The default interface is `127.0.0.1`. Pass `--port 0` for a free port, or a specific port to override the Voyd program. Stop the server with Ctrl+C.

- `GET /api/users/42` returns `{"id":42,"verbose":false}`.
- `GET /api/users/42?verbose=true` enables the option.
- `GET /api/users/42?verbose=1` returns 400 before running the callback.
- `GET /openapi.json` exposes the generated OpenAPI 3.1 document.

## Registration and execution

Use `voyd serve src -o` or compile with `optimize: true` in the SDK. The compiler can prove that some handlers run synchronously without access to a request task. The SDK prepares those GET and HEAD calls once during registration. For required numeric and boolean parameters and JSON results it can also use the [scalar callback ABI](abi.md) to pass the fields in one call. Use ordinary typed functions, closures and `json` in either build. The same validation, route precedence, response policy and error reporting apply.

`serve` grants `Routes` for its registration callback. The server validates the complete route table before binding the port. Each typed handler gets a prepared decoder built from the compiler's specialized data graph. OpenAPI uses that graph, including field comments, optional fields, custom wire representations and recursive references. Registration rejects mismatched path names, duplicate routes and unsupported request shapes.

`get`, `post`, `put`, `patch` and `delete` take a path and a callback with zero or one parameter. In place of a trailing block, pass a named function as in `get("/users/:id", lookup)`. `group` adds a prefix. The server selects a literal route before a placeholder route and returns 405 for a method the selected route does not handle. A callback with a parameter takes a record whose fields select inputs.

| Field     | Source                                                         |
| --------- | -------------------------------------------------------------- |
| `params`  | Required scalars, one per `:name` in the whole path            |
| `query`   | Scalars or repeated array values, with `?` on omittable fields |
| `headers` | Scalar headers, mapping underscores to hyphens                 |
| `body`    | JSON data for a non-GET route, optionally `body?`              |

URL values use UTF-8, signed decimal integers and the Boolean spellings `true` and `false`. Duplicate scalar fields, unknown fields in a declared query group and malformed values fail with 400. JSON uses decimal strings for 64-bit integers and base64 for bytes. The server rejects duplicate object keys and unknown fields, including inside nested records. A wrong body media type returns 415. The default JSON body limit is 1 MiB, with a 413 response if exceeded.

Return a `String`, `Bytes`, `void`, or one of the package's response values. `json(value, status: 201)`, `text(body)` and `html(markup)` all allow an explicit status. Raw HTML should contain only trusted markup. Returning `Html<Msg>` directly renders the VX tree with escaped text and embeds hydration data. `json(view)` instead sends the typed tree to an existing page. An explicitly supplied client module runs on rendered VX pages. [Reading Room](application.md) demonstrates this flow.

A response union can combine a typed page, a recoverable HTTP error and
typed JSON. For example, a handler may declare `-> Html<Msg> | Response`,
return a view on success and use `text("Try later", status: 409)` on failure.
Registration prepares each alternative and lists the possible media types
in OpenAPI. The server selects one encoder using the returned nominal value.
The status can come from a runtime expression, so the schema also includes
a default response for explicit status values.

OpenAPI preserves each route's field order and documentation even when two request types have the same structure. Recursive records and custom data representations use references into `components.schemas`. A response wrapper can choose its status at runtime. Its OpenAPI operation includes a `default` response describing the body for handler-selected statuses.

## Host grants and diagnostics

```ts
import { createSdk } from "@voyd-lang/sdk";

const app = await createSdk().serveWebApp({
  entryPath: "src/main.voyd",
  port: 0,
  onRequestError(error, request) {
    console.error(request.method, request.path, error);
  },
});

if (!app.success) throw new Error(JSON.stringify(app.diagnostics));
console.log(app.url, app.routes, app.stats);
try {
  const response = await fetch(app.url + "/api/users/42");
  console.log(await response.json());
} finally {
  await app.close();
}
```

`serveWebApp` explicitly grants the HTTP listener. A plain SDK `run` has no listener. Requests run with the capabilities supplied in `request`. Any handler that can observe a task or capability runs in a fresh request task, as do body readers, custom conversions and view rendering. Startup grants in `run` stay at startup. For example, pass `request: { handlers: { "app.read": (control, id) => control.tail(id) } }` for a handler invoking an operation identified by `app.read`. A missing operation, panic or unexpected host error yields a generic 500 response. The host can inspect the cause with `onRequestError`. The CLI reports causes and accepts separate `--request-output`, `--request-time` and `--request-adapter` grants.

`app.routes` lists each callback's effects. `app.openapi` is available even when `exposeOpenApi: false` disables the HTTP document. `app.stats` reports prepared request decoders, started callbacks and rejected inputs. The SDK accepts `maxBodyBytes` and `client` with the bundled ES module bytes or text. The CLI option `--client <path>` reads the module explicitly. No directory is served. Each listener uses the host's Node process, so isolate untrusted workloads and provision authentication, transport security and resource limits at the deployment boundary.

`await app.close()` stops accepting connections, cancels pending requests and waits for socket cleanup. Host handlers can observe cancellation through `control.signal`. Aborting `run.signal` also stops the server and rejects `app.closed` with a cancellation error.

Run `npx vitest run tests/integration/src/web.test.ts` to exercise real loopback registration, request permissions, decoding and error responses.
