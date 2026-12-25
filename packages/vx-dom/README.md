# Typed HTML and VX

An HTML expression produces an ordinary value. The [VX library](../std/src/vx.voyd) defines `Html<Msg>`, where `Msg` is the type of the messages a control can send to the application.

```voyd
use std::vx::all

pub union Msg
  Save
  Cancel

pub type Model = { title: String, saving: bool }

pub fn view(model: Model) -> Html<Msg>
  <section>
    <h2>{model.title}</h2>
    <button disabled={model.saving} on_click={Msg::Save {}}>Save</button>
    <button on_click={Msg::Cancel {}}>Cancel</button>
  </section>

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }
```

The return annotation supplies the message type to all children, including elements without controls. An incompatible `on_click` or a string in `disabled` is a type error. An embedded string becomes escaped text. Numbers and Booleans can also appear as text. An embedded `Html<Msg>` becomes a child. Use `fragment(items)` to insert an array of siblings.

Use an explicit `-> Html<Msg>` when a single button sends one variant to a
handler expecting the whole `Msg` union. This preserves the `$variant` tag
at the wire boundary. Without that context the control can infer just
`Msg::Save`, whose fields alone represent the message.

```voyd
fn draft() -> Html<Msg>
  <button on_click={Msg::Save {}}>Save</button>
```

## Boundary decisions

The compiler lowers markup to ordinary annotated functions in the importing module. This lets editor navigation follow a tag to its builder and an attribute to its parameter. The function signature controls which attributes and children are allowed.

VX uses an ordinary Voyd union with three variants. `Text` carries a string, `Fragment` groups siblings, and `Element` carries the tag, typed attributes, children, events and an optional key. The SDK transfers these values using its data codec. For example, Save crosses the boundary as `{ $variant: "Save" }`. An event contains a data value so that a server-rendered view can cross a process boundary without retaining server closures. The application explicitly chooses where updates run.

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

For a client-only application use `mountVxApp({ container, app })`. A compiled SDK program or a worker proxy implementing `run({ entryName, args })` can serve as the host. Each dispatched message runs `update(model, message)` followed by `view(model)`. The next update waits for both calls. Set `withEvent: true` to pass a third `VxInput` argument with the event name, current string value and checked state. Override export names with `exports: { view, update }`.

To update externally, pass `dispatch(message, input)` in place of `app` and call `await mounted.render(nextTree)` with the new view. Tests can await `mounted.idle()` to observe queued work. Call `mounted.dispose()` when removing the application.

## Elements and control behavior

All elements accept `id`, `class`, `title`, `aria_label`, `data_id` and a sibling `key`. The spellings `aria-label` and `data-id` work in markup. Keys must be unique among siblings and preserve node identity when items move. They stay out of the rendered attributes.

| Elements | Additional attributes and messages |
| --- | --- |
| `section article header footer main nav aside div` | Common attributes |
| `h1 h2 h3 h4 h5 h6 p span strong em small b i` | Common attributes |
| `ul li pre code label br hr blockquote del` | Common attributes |
| `table thead tbody tr` | Common attributes |
| `ol` | `start` as an `i32` |
| `th td` | `align` as `"left"`, `"center"` or `"right"` |
| `a` | `href`, `on_click` |
| `button` | `disabled`, `type`, `name`, `value`, `on_click` |
| `form` | `on_submit` |
| `input` | `disabled`, `type`, `name`, `value`, `placeholder`, `checked`, `on_input` |
| `textarea` | `disabled`, `name`, `value`, `placeholder`, `on_input` |

Use `<br />`, `<hr />` and `<input />` without children. A textarea may contain only text. Handled clicks suppress default actions. Mounted forms suppress native navigation. Hydration retains matching nodes, reports mismatches to the optional `onHydrationMismatch` callback and repairs the affected DOM. Edits made before hydration are preserved and reported to the corresponding input handler.

The renderer checks the entire tree before writing to the DOM. It accepts only supported elements, attributes and events, and allows relative links, HTTP, HTTPS, mail and telephone links. It rejects active markup, inline styles, nested forms and control names that shadow the form APIs used during rendering. Applications still control navigation, network access and resource limits. Treat messages from a client as untrusted data and validate them at the receiving endpoint.

## Defining an independent element library

The compiler resolves a single visible `@element(name: "...")` function per tag. Attributes become labeled arguments in source order, with hyphens mapped to underscores. To allow child content, include a labeled `children: Array<T>` parameter. Omitting that parameter forbids child content. The visible `@text()` function handles values that need conversion to the child type. These functions participate in normal visibility, type and effect checks.

```voyd
pub obj Piece { label: String, action: i32 }

@text()
fn phrase(value: String) -> Piece
  Piece { label: value, action: 0 }

@element(name: "button")
fn action({ on_click: i32, children: Array<Piece> }) -> Piece
  var label = ""
  for child in children:
    label = label + child.label
  Piece { label, action: on_click }

pub fn main() -> Piece
  <button on_click={7}>Step {2}</button>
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
npx vitest run packages/vx-dom/src tests/integration/src/vx.test.ts
VOYD_BROWSER='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  npx vitest run tests/integration/src/vx.test.ts
```

The first command runs the renderer tests and both compiler modes with Happy DOM. Set `VOYD_BROWSER` to a local Chromium executable for the additional real-browser check. Playwright opens isolated pages using the sandboxed browser. The browser runs the same Wasm bytes used for the original server render, verifies escaped text and node reuse, sends one typed save message, checks the disabled button, and exercises a checkbox with a typed input argument.
