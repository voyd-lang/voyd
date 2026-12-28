# Typed HTML and VX

Start with [HTML and VX](../reference/docs/language.md#html-and-vx), then [build an application](../reference/docs/language.md#vx-applications) or look up a [function or event](../reference/docs/language.md#vx-reference).

## Managed applications

The [counter](../reference/examples/counter.voyd) and [debounced search](../reference/examples/notes.voyd) both call `run(init: init, update: update, view: view)`. A single Wasm instance holds the model and handlers for the lifetime of the mount. The view returns `View<Msg>`. Each handler returns a message for `update(model, msg)`.

```voyd
fn view(model: Model) -> View<Msg>
  <section>
    <input value={model.query} on_input={(e) => Msg::Edited { text: e.value }} />
    <button on_click={() => Msg::Clear {}}>Clear</button>
  </section>
```

A handler can ignore its argument, capture row data or read a typed event. The host applies [event options](../reference/docs/language.md#event-options) during the native event. Put `submit_options={options(prevent_default: true)}` next to `on_submit` to handle a form in the app.

To start the compiled notes application in a browser, pass its Wasm bytes, a `WebAssembly.Module` or a successful SDK result.

```ts
import { mountVxProgram } from "@voyd-lang/vx-dom/browser"

const program = await WebAssembly.compileStreaming(fetch("/app.wasm"))
const app = mountVxProgram({
  container: document.querySelector("#app")!,
  program,
  services: ["time"],
  onError: console.error,
})
await app.ready
```

Call `await app.dispose()` when the container leaves the page. `await app.outcome` observes termination. A mount supplies the UI bridge and task runtime. Enable only the additional [services](../reference/docs/language.md#browser-runtime) used by the application. For worker isolation pass a compiled SDK result or `programFromModule(module)` from `@voyd-lang/sdk/selfhost/browser` and set `isolation: "worker"`.

For [managed hydration](../reference/docs/language.md#hydrate-a-server-rendered-view), project a static tree in Voyd and call `renderVxPage` with the public seed. Use `hydrateVxProgram` with a matching schema version and a restore entry. The browser reconstructs local callbacks. Keep private fields out of the seed.

## Portable views

A static renderer, JavaScript-owned application or web server can use a portable tree where every message is serializable. For example, the following controls send one of two messages.

```voyd
use std::vx::all

pub union Msg
  Save
  Cancel

pub type Model = { title: String, saving: bool }

pub fn view(model: Model) -> Html<Msg>
  <section>
    <h2>{model.title}</h2>
    {on<Msg>(<button disabled={model.saving}>Save</button>, event: "click", message: Msg::Save {})}
    {on<Msg>(<button>Cancel</button>, event: "click", message: Msg::Cancel {})}
  </section>

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }
```

The return annotation supplies the message type to all children, including elements without controls. An incompatible message in `on` or a string in `disabled` is a type error. An embedded string becomes escaped text. Numbers and Booleans can also appear as text. An embedded `Html<Msg>` becomes a child. Use `fragment(items)` to insert an array of siblings.

Use an explicit `-> Html<Msg>` when a single button sends one variant to a
handler expecting the whole `Msg` union. This preserves the `$variant` tag
at the wire boundary. Without that context the control can infer just
`Msg::Save`, whose fields alone represent the message.

```voyd
fn draft() -> Html<Msg>
  on<Msg>(<button>Save</button>, event: "click", message: Msg::Save {})
```

## Components

Define a module function whose name starts with an uppercase letter and contains no underscores. The compiler can infer the message parameter of a component that returns independent markup. An explicit generic result works too.

```voyd
use std::vx::all

fn PageHeader<Msg>({ title: String }) -> Html<Msg>
  <header><h1>{title}</h1></header>

pub fn article(title: String) -> Html<i32>
  <article><PageHeader title={title} /></article>
```

The parent supplies `i32` for `Msg`. The equivalent direct call is `PageHeader<i32>(title: title)`. The editor follows a tag to its declaration and an attribute to its parameter.

Export a component with `pub` and import it by name, by wildcard or with an UpperCamelCase alias. Only the imported spelling is in scope. Methods and private functions in other modules stay out of the search. Two eligible declarations for one tag are ambiguous before the compiler checks props. Use distinct import aliases to choose between them.

To migrate, remove `@element(name: "...")` and give the function and tag the same UpperCamelCase name. Custom lowercase, hyphenated and namespaced tag mappings are gone. Standard HTML tags keep their lowercase spelling. For direct calls and selective imports, change `vx_article` to `HtmlArticle`, `vx_h1` to `HtmlH1`, and so on. The Markdown component is now imported with `use pkg::markdown::Markdown`. The `@text()` conversion hook remains available.

## Static HTML from Voyd

The [static blog](../../examples/static-blog.voyd) renders typed posts and Markdown with no site-specific JavaScript. Run these commands from a built checkout to generate two linked pages.

```sh
mkdir -p build/blog
node apps/cli/bin/vt.js run examples/static-blog.voyd --grant external:voyd:markdown/renderer@2::to_static > build/blog/index.html
node apps/cli/bin/vt.js run examples/static-blog.voyd --entry about --grant external:voyd:markdown/renderer@2::to_static > build/blog/about.html
```

`render_static(tree)` returns an escaped fragment. `render_document(page)` requires a [complete page](../reference/docs/language.md#document-elements) and writes the doctype. Both return `Result<String, String>` and run entirely in Voyd. The Markdown grant above is for converting the post body to a tree. A live view can pass through `render_static` directly because the renderer validates event names without reading messages. Use `without_events` when you want to return a `PageHtml` from an entry point.

Already compiled programs that request `voyd.std.vx.render` keep the `vx` grant or `grants: [vxRenderer()]` from `@voyd-lang/sdk`. When updating source, remove `VxRenderer` from effect rows that only used it for static rendering. Recompile before dropping the grant. JavaScript callers of `renderNodeToString` and hydration APIs keep their existing renderer.

## Boundary decisions

A managed host exchanges version 2 frames and typed snapshots with Voyd. The host renders controls and returns the frame ID and listener slot for each interaction. Callbacks, captured values and application messages stay in Voyd. For a UI toolkit or a test host, import `Ui` and the protocol types from [`@voyd-lang/vx-dom/host`](src/host.ts). The [adapter contract](../reference/docs/language.md#implement-a-ui-host) covers delivery, retirement and task ordering. The integration suite runs the [picker](../reference/examples/picker.voyd) with both the DOM adapter and an [in-memory host](../../tests/integration/src/vx-managed.test.ts).

A portable version 1 tree carries data in each event. For example, the Save message crosses the boundary as `{ $variant: "Save" }`. A server can send these trees to a browser without retaining closures.

## Rendering the same view on a server and in a browser

A [web route](../web/README.md) can return `Html<Msg>` directly. The server writes a container with ID `voyd-app` and a JSON script containing the hydration data. Pass a client module explicitly to enable interaction. The [Reading Room](../../examples/reading-room/README.md) example demonstrates a browser that posts messages to the server.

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

For a JavaScript-owned model use `mountVxApp({ container, app })`. A compiled SDK program or a worker proxy implementing `run({ entryName, args })` can serve as the host. Each dispatched message runs `update(model, message)` followed by `view(model)`. The next update waits for both calls. Set `withEvent: true` to pass a third `VxInput` argument with the event name, current string value and checked state. Override export names with `exports: { view, update }`.

To update externally, pass `dispatch(message, input)` in place of `app` and call `await mounted.render(nextTree)` with the new view. Tests can await `mounted.idle()` to observe queued work. Call `mounted.dispose()` when removing the application.

## Elements and control behavior

The [elements and attributes](../reference/docs/language.md#elements-and-attributes) and [event labels](../reference/docs/language.md#controls-and-events) in the reference come from the same policy as the tag constructors. The renderer validates the whole tree before writing to the DOM. Keys preserve sibling identity through moves and stay out of rendered attributes. A textarea accepts only text. A select derives the selected option from its controlled value.

Portable mounts prevent handled click defaults and native form submission. Managed apps control these behaviors with [event options](../reference/docs/language.md#event-options). Both modes keep edits made before hydration, report mismatches to `onHydrationMismatch` and repair the affected DOM.

Treat messages received by a server as untrusted data. Validate them at the endpoint. Use `allowImages: false` to disable image loads in a preview and choose services and execution limits appropriate to the program's origin.

## Defining an independent element library

For an independent library, declare an UpperCamelCase function that returns the same type as an `@text()` function in its module. Attributes become labeled arguments in source order, with hyphens mapped to underscores. To allow child content, include a labeled `children: Array<T>` parameter. Omitting that parameter forbids child content. The visible `@text()` function handles values that need conversion to the child type. These functions participate in normal visibility, type and effect checks.

```voyd
pub obj Piece { label: String, action: i32 }

@text()
fn phrase(value: String) -> Piece
  Piece { label: value, action: 0 }

fn Action({ on_click: i32, children: Array<Piece> }) -> Piece
  var label = ""
  for child in children:
    label = label + child.label
  Piece { label, action: on_click }

pub fn main() -> Piece
  <Action on_click={7}>Step {2}</Action>
```

This module returns a `Piece` with label `Step 2` and action `7`. It has no dependency on VX or a DOM renderer.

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
