# Typed HTML and VX

Start with [HTML and VX](../reference/docs/language.md#html-and-vx), then [build an application](../reference/docs/language.md#vx-applications) or look up a [function or event](../reference/docs/language.md#vx-reference).

## Managed applications

The [counter](../reference/examples/counter.voyd) and [debounced search](../reference/examples/notes.voyd) both call `run(init: init, update: update, view: view)`. A single Wasm instance holds the model and handlers for the lifetime of the mount. The view returns `Html`. A callback may post zero or more messages. VX calls `update` in posting order and presents one new frame after the last update.

```voyd
use std::vx::all

obj Model { query: String }

@derive(Messages)
union Msg
  Edited { text: String }
  Clear

fn view(model: Model) -> Html
  <section>
    <input value={model.query} on_input={(e) => Msg::edited(text: e.value)} />
    <button on_click={() => Msg::clear()}>Clear</button>
  </section>
```

`@derive(Messages)` generates a sender for each variant. `Msg::clear()` posts `Msg::Clear {}`. For a value you already have, call `messages::post<Msg>(value)`.

A handler can ignore its argument, capture row data or read a typed event. The host applies [event options](../reference/docs/language.md#event-options) during the native event. Put `submit_options={event::options(prevent_default: true)}` next to `on_submit` to handle a form in the app.

To start the compiled notes application in a browser, pass its Wasm bytes, a `WebAssembly.Module` or a successful SDK result.

```ts
import { mountVxProgram } from "@voyd-lang/vx-dom/browser"

const program = await WebAssembly.compileStreaming(fetch("/app.wasm"))
const app = mountVxProgram({
  container: document.querySelector("#app")!,
  program,
  services: ["time.sleep"],
  onError: console.error,
})
await app.ready
```

A mount accepts individual services such as `storage.read`, `clipboard.write` and `canvas.draw`. Use `storage`, `clipboard`, `canvas` or `routing` when the app needs both halves. Routing covers the current location and same-origin history. Loading another page requires `navigation.external`. Use `time.clock` for readings, `time.sleep` for delays and `time` for both. Interval and animation subscriptions have a separate `timers` grant.

Call `await app.dispose()` when the container leaves the page. `await app.outcome` observes termination. A mount supplies the UI bridge and task runtime. Enable only the additional [services](../reference/docs/language.md#browser-runtime) used by the application. For worker isolation pass a compiled SDK result or `programFromModule(module)` from `@voyd-lang/sdk/selfhost/browser` and set `isolation: "worker"`.

For [managed hydration](../reference/docs/language.md#hydrate-a-server-rendered-view), project a static tree in Voyd and call `renderVxPage` with the public seed. Use `hydrateVxProgram` with a matching schema version and a restore entry. The browser reconstructs local callbacks. Keep private fields out of the seed.

### Session changes and typed storage

Give the mount SDK grants for [`pkg::auth`](../auth/README.md) and [`std::storage`](../std/README.md). To receive a notice when the session may have changed, also register the auth client under a stable key. These options work with both mount and hydration, in the page or with worker isolation.

```ts
import { browserAuth, indexedDbStorage, stepUpError } from "@voyd-lang/sdk/browser"
import { mountVxProgram } from "@voyd-lang/vx-dom/browser"

const auth = browserAuth()
const db = indexedDbStorage({ namespace: "reader" })
const app = mountVxProgram({
  container,
  program,
  grants: [...auth.grants, db.persistent[0]],
  invalidations: { auth },
  services: ["api.read"],
  onUnauthorized: auth.invalidate,
  onForbidden: stepUpError,
})
```

Here the app can read persistent preferences. Spread `...db.persistent` to allow writes too. The separate VX `storage` service allows direct access to the origin's Web Storage. Leave it off when using only the typed provider. Keep credentials, recovery codes and enrollment secrets out of storage, public seeds and serialized views.

At the root of the app, pass `subscriptions: subscriptions` to `run`. Add `Refresh { initial: bool }` to `Msg`.

```voyd
fn subscriptions(model: Model) -> Sub<Msg>
  sub::invalidations<Msg>("auth") do(initial):
    Msg::Refresh { initial }
```

VX sends `true` once when it installs the subscription after rendering or hydrating. Keep the subscription active across redraws. In `update`, call `auth::resume()` on that first message and wait for the result before starting cancellable reads. Preserve a pending email or MFA step in local state across invalidations. Finish it before loading the viewer.

For a completed or absent flow, clear the old viewer and use `perform_latest<Msg>("viewer")` to run `auth::current()` and any dependent profile lookup together. A later `false` asks for the same fresh read and supersedes stale work. Only `Ok(None)` confirms an anonymous session. Offer a retry on errors. The signal carries no identity or credentials.

Removing the subscription or calling `await app.dispose()` unsubscribes the listener. The host owns the providers. Call `auth.dispose()` and `db.close()` after their last mount finishes.

### Protected API calls

`api.read` grants GET access under `/api/`. Grant `api.write` only to code trusted to send authenticated JSON POST requests to **every** endpoint under that prefix. Both use same-origin credentials, bypass the browser's HTTP cache and reject redirects. Writes include `X-Voyd-CSRF: 1`. Keep the auth routes at `/auth` or another prefix outside `/api/` so that only the auth client grant provides access to those operations. Check identity and permissions on the server for each action.

The optional `onUnauthorized` callback receives no data and runs on HTTP 401. With `onForbidden: stepUpError`, a 403 JSON response from `auth::web::require_recent_mfa` can deliver a validated challenge to the calling Voyd code. Use `ssr::post` for step-up, including sensitive reads. The service requires the configured Origin and CSRF header on every step-up request. Inspect the returned error string to distinguish a challenge from an ordinary denial.

```voyd
use pkg::auth::{ AuthError, Challenge }
use std::json

fn required_challenge(error: String) -> Optional<Challenge>
  match json::decode<AuthError>(error)
    Ok { value: StepUpRequired { challenge } }: Some { value: challenge }
    else: None {}
```

Show the user the offered methods. Pass `challenge.id` to `auth::mfa::verify_totp` or `auth::mfa::verify_passkey` and wait for success. Let the user retry the action explicitly. VX never replays the rejected write.

## Portable views

A static renderer, JavaScript-owned application or web server can use a portable tree where every message is serializable. For example, the following controls send one of two messages.

```voyd
use std::vx::all

pub union Msg
  Save
  Cancel

pub type Model = { title: String, saving: bool }

pub fn view(model: Model) -> portable::Html<Msg>
  portable::node<Msg>(<section />, [
    portable::plain<Msg>(<h2>{model.title}</h2>),
    portable::on<Msg>(<button disabled={model.saving}>Save</button>, event: "click", message: Msg::Save {}),
    portable::on<Msg>(<button>Cancel</button>, event: "click", message: Msg::Cancel {})
  ])

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }
```

An embedded string becomes escaped text. Numbers and Booleans can also appear as text. VX passes an embedded `Html` through and groups an array such as `{items}` with `fragment(items)`.

Use `portable::plain<M>` for markup with no listeners. `portable::on<M>` attaches a data message to one element. `portable::node<M>` fills an empty element with portable children. `portable::snapshot(tree)` produces a static copy of any `Html` tree, omitting callbacks without running them.

## Components

Define a module function with an uppercase name. A component can declare `Html` or let the compiler infer it from markup.

```voyd
use std::vx::all

fn PageHeader({ title: String }) -> Html
  <header><h1>{title}</h1></header>

fn article(title: String) -> Html
  <article><PageHeader title={title} /></article>
```

The equivalent direct call is `PageHeader(title: title)`. The editor follows a tag to its declaration and an attribute to its parameter.

Export a component with `pub` and import it by name, by wildcard or with an UpperCamelCase alias. Only the imported spelling is in scope. Methods and private functions in other modules stay out of the search. Two eligible declarations for one tag are ambiguous before the compiler checks props. Use distinct import aliases to choose between them.

Import `std::vx::all` for the VX provider or select `std::vx::markup` alongside the names you need. The provider exports the lowercase tags, including document tags. See the [VX reference](../reference/docs/language.md#vx-reference) for the import list. Components use their visible UpperCamelCase names.

## Static HTML from Voyd

The [static blog](../../examples/static-blog.voyd) renders typed posts and Markdown with no site-specific JavaScript. Run these commands from a built checkout to generate two linked pages.

```sh
mkdir -p build/blog
node apps/cli/bin/vt.js run examples/static-blog.voyd --grant external:voyd:markdown/renderer@2::to_static > build/blog/index.html
node apps/cli/bin/vt.js run examples/static-blog.voyd --entry about --grant external:voyd:markdown/renderer@2::to_static > build/blog/about.html
```

`render_static(tree)` returns an escaped fragment. `render_document(page)` requires a [complete page](../reference/docs/language.md#document-elements) and writes the doctype. Both return `Result<String, String>` and run entirely in Voyd. The Markdown grant above is for converting the post body to a tree. A live view can pass through `render_static` directly because the renderer validates event names without reading messages. Use `markup::without_events(tree)` to remove handlers from an `Html` value or `portable::snapshot(tree)` to export `portable::Html<void>`.

Already compiled programs that request `voyd.std.vx.render` keep the `vx` grant or `grants: [vxRenderer()]` from `@voyd-lang/sdk`. When updating source, remove `VxRenderer` from effect rows that only used it for static rendering. Recompile before dropping the grant. JavaScript callers of `renderNodeToString` and hydration APIs keep their existing renderer.

## Boundary decisions

A managed host exchanges version 2 frames and typed snapshots with Voyd. The host renders controls and returns the frame ID and listener slot for each interaction. Callbacks, captured values and application messages stay in Voyd. For a UI toolkit or a test host, import `Ui` and the protocol types from [`@voyd-lang/vx-dom/host`](src/host.ts). The [adapter contract](../reference/docs/language.md#implement-a-ui-host) covers delivery, retirement and task ordering. The integration suite runs the [picker](../reference/examples/picker.voyd) with both the DOM adapter and an [in-memory host](../../tests/integration/src/vx-managed.test.ts).

A portable version 1 tree carries data in each event. For example, the Save message crosses the boundary as `{ $variant: "Save" }`. A server can send these trees to a browser without retaining closures.

## Rendering the same view on a server and in a browser

Start with [the SSR starter](../../apps/cli/README.md#serve-interactive-pages) for a complete mount. The [client](../../apps/cli/templates/vx-ssr/client/main.js) uses `grants: [pageRequests(Pages.fetch)]` to fetch and validate page data against the generated operation contract. A custom handler can call `fetchVxSeed(Pages.fetch, path, control.signal)` and resume with the returned result. Superseding a navigation aborts the seed request. The displayed page remains interactive until the replacement is ready.

Grant `api.read` for `ssr::get<T>` or `ssr::revalidate<T, M>` and `api.write` for `ssr::post<B, T>`. These independent services permit same-origin GET and JSON POST respectively under `/api/` and refuse redirects. The [starter walkthrough](../reference/docs/language.md#call-an-api-from-a-page) shows optimistic rendering and rollback. A cancelled POST may already have taken effect.

A [web route](../web/README.md) can return `portable::Html<Msg>` directly. The server writes a container with ID `voyd-app` and a JSON script containing the hydration data. Pass a client module explicitly to enable interaction. The [Reading Room](../../examples/reading-room/README.md) example demonstrates a browser that posts messages to the server.

For a standalone server, compile the source with the SDK and call the view. Here `program` is a successful SDK compile result.

```ts
import { renderVxToString } from "@voyd-lang/vx-dom/server"

const initialModel = { title: "Edit <draft>", saving: false }
const tree = await program.run({ entryName: "view", args: [initialModel] })
const { html, hydrationData } = await renderVxToString({ tree })
const page = `<div id="voyd-app">${html}</div>
<script type="application/json" data-voyd-hydration="#voyd-app">${hydrationData}</script>`
```

Use the JSON string directly in that non-executable script. The renderer escapes HTML and script data separately. A versioned hydration frame contains the tree and its typed messages. It preserves signed 64-bit values, bytes and special floating-point values. The client supplies its initial model separately. Keep secrets out of view data and event payloads.

The client below assumes that the same compiled module is available as `wasm`. It runs the Voyd update and view in the browser.

```ts
import { runWasm } from "@voyd-lang/sdk/js-host"
import {
  createVoydVxAppRuntime, hydrateVxApp, readVoydHydrationRoot
} from "@voyd-lang/vx-dom/browser"

const app = createVoydVxAppRuntime({
  host: { run: (options) => runWasm({ wasm, ...options }) },
  initialModel: { title: "Edit <draft>", saving: false }
})
const mounted = await hydrateVxApp({ ...readVoydHydrationRoot(), app })
```

For a JavaScript-owned model use `mountVxApp({ container, app })`. A compiled SDK program or a worker proxy implementing `run({ entryName, args })` can serve as the host. Each dispatched message runs `update(model, message)` followed by `view(model)`. The next update waits for both calls. Set `withEvent: true` to pass a third `portable::Input` argument with the event name, current string value and checked state. Override export names with `exports: { view, update }`.

To update externally, pass `dispatch(message, input)` in place of `app` and call `await mounted.render(nextTree)` with the new view. Tests can await `mounted.idle()` to observe queued work. Call `mounted.dispose()` when removing the application.

## Elements and control behavior

The [elements and attributes](../reference/docs/language.md#elements-and-attributes) and [event labels](../reference/docs/language.md#controls-and-events) in the reference come from the same policy as the tag constructors. The renderer validates the whole tree before writing to the DOM. Keys preserve sibling identity through moves and stay out of rendered attributes. A textarea accepts only text. A select derives the selected option from its controlled value.

Portable mounts prevent handled click defaults and native form submission. Managed apps control these behaviors with [event options](../reference/docs/language.md#event-options). Both modes keep edits made before hydration, report mismatches to `onHydrationMismatch` and repair the affected DOM.

Treat messages received by a server as untrusted data. Validate them at the endpoint. Use `allowImages: false` to disable image loads in a preview and choose services and execution limits appropriate to the program's origin.

## Defining an independent element library

See [Markup providers](../reference/docs/language.md#markup-providers) for a complete example without VX. Replace `@text()` with an `@markup()` module that exports your text function as `child`. Add overloads for other accepted values. For example, VX exports `fragment` as `child` to handle arrays.

## Verification

The [renderer policy](src/policy.ts) also defines the ordered fields, element
parameters and event names for [std::vx](../std/src/vx.voyd). After editing
the policy run `npm run generate:vx`, `node scripts/native/abi.mjs` and
`npm run bundle:sources` from the repository root. `npm run generate:vx -- --check`
renders every supported element with all its attributes and checks the
generated declarations. `npm run check` includes that check.

```sh
npx vitest run packages/vx-dom/src tests/integration/src/vx.test.ts tests/integration/src/vx-managed.test.ts
VOYD_BROWSER='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  npx vitest run tests/integration/src/vx.test.ts
```

The first command runs the renderer tests and both compiler modes with Happy DOM. Set `VOYD_BROWSER` to a local Chromium executable for the additional real-browser check. Playwright opens isolated pages using the sandboxed browser. Browser checks cover portable hydration, real input and navigation, denied storage writes, high-density canvas output and rejection of malformed drawing commands.
