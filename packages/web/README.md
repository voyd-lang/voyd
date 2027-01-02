# Serving a Voyd application

The [web package](src/pkg.voyd) exports ordinary functions. A route can live in its own module and can capture values in a closure.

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

Use `voyd serve src -o --runtime native` to run the same routes on Wasmtime. Both hosts also accept a file from `voyd build src -o --target wasm`. The [native guide](../../native/README.md) covers standalone images and application-specific grants.

- `GET /api/users/42` returns `{"id":42,"verbose":false}`.
- `GET /api/users/42?verbose=true` enables the option.
- `GET /api/users/42?verbose=1` returns 400 before running the callback.
- Pass `--openapi` to publish the generated OpenAPI 3.1 document at `GET /openapi.json`. The default is 404.

## Typed JSON across a suspension

Save this example as `server.voyd`. The request body stays available after the timer completes. The same annotations drive validation, OpenAPI and the optimized entry point.

```voyd
use pkg::web::all
use std::time

type Line = { price: i32, quantity: i32 }

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    post("/total") do(req: { body: { lines: Array<Line> } }):
      time::sleep(1i64)
      var total = 0
      for line in req.body.lines:
        total += line.price * line.quantity
      json({ total })
```

Run `voyd serve server.voyd -o --request-grant time.sleep` to grant the handler a clock. In another terminal, the following request returns `{"total":36}`.

```sh
curl --json '{"lines":[{"price":12,"quantity":2},{"price":4,"quantity":3}]}' http://127.0.0.1:3000/total
```

## Registration and execution

Use `voyd serve src -o` or compile with `optimize: true` in the SDK. The compiler can prove that some handlers run synchronously without access to a request task. The SDK prepares those GET and HEAD calls once during registration. For required numeric and boolean parameters and JSON results it can also use the [scalar callback ABI](../../docs/architecture/wasm-abi.md) to pass the fields in one call. Effectful callbacks can also use [typed arguments and results](../../docs/architecture/wasm-abi.md#resumable-request-callbacks) around ordinary suspensions, including asynchronous I/O. The SDK prepares required scalar fields, nested records and arrays of fixed-shape rows from the route schema. Use ordinary typed functions, closures and `json` in either build. The same validation, route precedence, response policy and error reporting apply.

`serve` grants `Routes` for its registration callback. The server validates the complete route table before binding the port. Each typed handler gets a prepared decoder built from the compiler's specialized data graph. OpenAPI uses that graph, including field comments, optional fields, custom wire representations and recursive references. Registration rejects mismatched path names, duplicate routes and unsupported request shapes.

`get`, `post`, `put`, `patch` and `delete` take a path and a callback with zero or one parameter. In place of a trailing block, pass a named function as in `get("/users/:id", lookup)`. `group` adds a prefix. The server selects a literal route before a placeholder route and returns 405 for a method the selected route does not handle. A callback with a parameter takes a record whose fields select inputs.

| Field     | Source                                                         |
| --------- | -------------------------------------------------------------- |
| `params`  | Required scalars, one per `:name` in the whole path            |
| `query`   | Scalars or repeated array values, with `?` on omittable fields |
| `headers` | Scalar headers, mapping underscores to hyphens                 |
| `body`    | JSON data for a non-GET route, optionally `body?`              |

URL values use UTF-8, signed decimal integers and the Boolean spellings `true` and `false`. Duplicate scalar fields, unknown fields in a declared query group and malformed values fail with 400. JSON uses decimal strings for 64-bit integers and base64 for bytes. The server rejects duplicate object keys and unknown fields, including inside nested records. A wrong body media type returns 415. The default JSON body limit is 1 MiB, with a 413 response if exceeded.

Return a `String`, `Bytes`, `void`, or one of the package's response values. `json(value, status: 201)`, `text(body)` and `html(markup)` all allow an explicit status. Raw HTML should contain only trusted markup. Use `portable::snapshot(tree)` to return a static VX page. Returning `portable::Html<Msg>` directly renders the VX tree with escaped text and embeds hydration data. `json(view)` instead sends the typed tree to an existing page. An explicitly supplied client module runs on rendered VX pages. [Reading Room](../../examples/reading-room/README.md) demonstrates this flow.

A response union can combine a typed page, a recoverable HTTP error and
typed JSON. For example, a handler may declare `-> portable::Html<Msg> | Response`,
return a view on success and use `text("Try later", status: 409)` on failure.
Registration prepares each alternative and lists the possible media types
in OpenAPI. The server selects one encoder using the returned nominal value.
The status can come from a runtime expression, so the schema also includes
a default response for explicit status values.

On Node, for a compact body with required Boolean and 32-bit integer fields in declaration order, the prepared reader can recognize the complete JSON spelling directly. It verifies the delimiters, keys, values and end of input before invoking a handler. Other spellings, including escaped keys, whitespace, reordered fields and decimal exponents, use the full JSON reader. Both paths enforce the body limit, media type, UTF-8, duplicate keys and typed validation. A fallback reuses the bytes or parsed value. The SDK never rereads the stream or retries the handler.

OpenAPI preserves each route's field order and documentation even when two request types have the same structure. Recursive records and custom data representations use references into `components.schemas`. A response wrapper can choose its status at runtime. Its OpenAPI operation includes a `default` response describing the body for handler-selected statuses.

## Cookies, response headers and redirects

Grant specific names using `voyd serve src --web web.json` on either runtime. The Node SDK accepts the same object in the `web` option.

```json
{
  "cookies": ["theme"],
  "headers": ["X-View"],
  "redirects": true
}
```

```voyd
use pkg::web::all

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/theme") do:
      json({ theme: cookies::get("theme") ?? "light" })
    post("/theme") do(req: { body: { dark: bool } }):
      let theme = if req.body.dark: "dark" else: "light"
      let options = cookies::options(max_age: 86400)
      match cookies::set("theme", theme, options: options)
        Ok: redirect("/theme")
        Err: text("Cannot save theme", status: 500)
    delete("/theme") do:
      match cookies::remove("theme")
        Ok: no_content()
        Err: text("Cannot remove theme", status: 500)
```

Cookie names are case-sensitive. Reads return `None` for absent, ambiguous or unapproved names. The default cookie is host-only with `Path=/`, `Secure`, `HttpOnly` and `SameSite=Lax`. Use HTTPS. Override `path`, `secure`, `http_only`, `same_site` or `max_age` in seconds with `cookies::options`. Remove a cookie at the same path used when setting it. Each write emits a separate `Set-Cookie` field.

Use `headers::set("X-View", "profile")` to replace a field and `headers::append("X-View", "compact")` to add a value. Header names are case-insensitive. Both functions and cookie writes return `Result<Unit, WebError>`. The host rejects invalid names and values, unapproved names and field limits above 4 KiB per value, 64 fields or 16 KiB in total. Omitting an entire grant leaves the corresponding operations unavailable. Cookies, transport headers, CORS policy and `Location` cannot be set through these functions.

`redirect("/theme")` uses status 303. Pass `status:` for 301, 302, 307 or 308. The host accepts a local path starting with a single slash and rejects backslashes, spaces and control characters. All metadata is staged per request and applied after the handler and response encoder succeed, including for JSON, HTML and empty bodies. Cancellation and unhandled errors discard pending changes.

### Credential permissions

The server rejects raw cookie and proxy authorization headers in request records. To read the Authorization field, grant `authorization` and use `Authorization::get()` or a typed `headers: { authorization: String }` field. A redirect grant or another response header has no effect on that permission. Duplicate security headers fail closed. Ordinary cookies can use the `__Host-` and `__Secure-` prefixes under their exact names. The host enforces their Secure and root-path requirements and the HttpOnly requirement for `__Http-` and `__Host-Http-`.

```json
{
  "origin": "https://journal.example",
  "credentialCookies": ["__Host-journal"],
  "authorization": true
}
```

Each entry in `credentialCookies` is isolated from `cookies`. Overlap is an error. Use `CredentialRead::get(name)` for an optional value. A duplicate or malformed value is denied. Use `CredentialWrite::check(name)` before changing persistent state, then `CredentialWrite::set(name, value, max_age)` or `CredentialWrite::clear(name)` after commit. Cookies always use Secure, HttpOnly, SameSite=Lax and Path=/. An HTTP error response discards staged credentials. Responses involving credentials receive `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.

Grant `origin` and call `check_write()?` before a browser mutation. This helper returns `Result<Unit, WebError>` and delegates to `RequestProtection::check_write()`. It permits POST, PUT, PATCH and DELETE with an exact matching Origin and `X-Voyd-CSRF: 1`. If present, Sec-Fetch-Site must be same-origin. Supply a canonical HTTPS origin without a path, or HTTP localhost for development. Credential cookie accesses on unsafe methods enforce these checks even if the application omits the explicit call. GET and HEAD can read credentials. Never use a GET route for ordinary state changes. The application must authenticate and authorize each request separately.

`navigationCookies` reserves exact `__Host-` names for a trusted request adapter. They must be disjoint from both cookie lists and require a pinned origin. Only the host's `requestGrants` callback receives a navigation object. On GET it can stage a binding and HTTPS redirect, or verify the original binding and allow credential delivery on that callback. Verification never satisfies `check_write`. A protected write can cancel the binding. The application cannot use the local redirect helper to redirect to an external origin. See [OpenID Connect](../auth/API.md#openid-connect) for the adapter that validates the provider and browser.

## Rate limits

Use a fixed window to limit any operation. Grant clock access and read/write access to the selected collection. The VX SSR starter includes `limits`.

```voyd
use pkg::web::rate_limit
use std::time::Duration

let posts = rate_limit::collection("limits", limit: 10, interval: Duration::from_secs(60i64))

fn charge(user_id: String) -> Result<Unit, rate_limit::Failure>
  posts.take("post/" + user_id)
```

Charge before expensive work. Give independent limits different key prefixes. Return HTTP 429 for `rate_limit::Error::RateLimited` and handle storage failures separately. A fixed window allows bursts at its boundary. Bound key creation, clean up expired rows and share a transactional store across instances.

For an application-owned repository, `rate_limit::next(current, now: ms, limit: n, interval: duration)` computes the next window. Persist it with a conditional write before allowing the operation.

## Node host grants and diagnostics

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

`serveWebApp` explicitly grants the HTTP listener. A plain SDK `run` has no listener. Requests run with the capabilities supplied in `request`. Any handler that can observe a task or capability runs in a fresh request task, as do custom conversions and view rendering. The SDK can read and validate a plain typed body before allocating a task. Each request owns its data across waits. Startup grants in `run` stay at startup. Import `grant` from `@voyd-lang/sdk` and pass `request: { grants: [grant.handler("app.read", (control, id) => control.tail(id))] }` for a handler invoking an operation identified by `app.read`. A missing operation, panic or unexpected host error yields a generic 500 response. The host can inspect the cause with `onRequestError`. The CLI reports causes and accepts separate `--request-grant output`, `--request-grant time.sleep` and `--request-grant adapter:<interface>` grants.

The optional `requestGrants({ method, path, route, params, signal })` callback returns additional grants for one matched request. It receives the encoded path without query parameters, the route pattern, decoded path parameters and a cancellation signal. Share a database pool across calls and capture request-local values inside each grant. A callback cannot override a static operation, replace an existing adapter or weaken limits. The host rejects client-only capabilities in request grants, including grants delegated to a package adapter. Requests with sensitive web grants redact errors and detached failures before reporting.

`app.routes` lists each callback's effects. `app.openapi` is available locally. Only `exposeOpenApi: true` publishes the HTTP document. `app.stats` reports prepared request decoders, started callbacks and rejected inputs. The SDK accepts `maxBodyBytes` and `client` with the bundled ES module bytes or text. The CLI option `--client <path>` reads the module explicitly. No directory is served. Each listener uses the host's Node process, so isolate untrusted workloads and provision authentication, transport security and resource limits at the deployment boundary.

`await app.close()` stops accepting connections, cancels pending requests and waits for socket cleanup. Host handlers can observe cancellation through `control.signal`. Disconnects and shutdown also abandon blocked Voyd continuations when the host ignores the signal. Pass the signal to cancellable I/O to stop the underlying platform work. Aborting `run.signal` also stops the server and rejects `app.closed` with a cancellation error.

Run `npx vitest run tests/integration/src/web.test.ts` for Node integration. Run `npm run test:native` to replay the same programs on Node and Wasmtime, including typed requests, task cancellation, VX and OpenAPI.
