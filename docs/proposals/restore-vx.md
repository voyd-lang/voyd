# Restore VX as an Elm-inspired application framework

**Decision** — Adopt a single managed Voyd run per mounted application and use scoped effects to schedule work. Keep static rendering, server-driven interaction and the JavaScript-owned adapter available independently. See the [VX guide](../../packages/reference/docs/language.md#html-and-vx) for usage.

The [earlier framework](https://github.com/voyd-lang/voyd/blob/4d3996b095fb14c45f5d8d9c439ddca9c665721a/packages/reference/docs/vx.md) is the feature baseline. We want to recover the applications people could build with it. The version 1 data protocol and renderer grants remain available to hosts. Older compiler hooks and command payloads are outside that compatibility promise.

## The application boundary

A model holds state. A message represents something that happened. The application defines `init`, `update`, `view` and, when needed, `subscriptions`. Both initialization and update return a model. A transition can request future messages through ordinary Voyd functions. The runtime owns the loop, event ordering, child tasks and cleanup.

A counter can keep its existing [functions](../../packages/reference/examples/counter.voyd) and add an entry point.

```voyd
use std::vx::all

pub fn main(): AppRuntime -> void
  run(init: init, update: update, view: view)
```

Call `run(init: init, update: update, view: view)`. Add `subscriptions: subscriptions` for ongoing sources. All views return `Html`. Each event handler can post zero or more messages. `run` calls `update(model, msg)` for each in order, then renders once if any were posted. Direct callbacks preserve effect requirements through specialization. The application defines its effects and providers. The host starts the entry and supplies the UI adapter and runtime.

### Debounced search

A notes app captures the current query and a snapshot of the notes. Updating the model immediately keeps the field responsive. After 300 ms without another edit, the task sends the matches to the same update function.

```voyd
use std::time
use std::vx::all

obj Model { query: String, results: Array<String>, pending: bool }

@derive(Messages)
union Msg
  Edited { text: String }
  Found { titles: Array<String> }

fn init() -> Model
  Model { query: "", results: [], pending: false }

fn update(model: Model, msg: Msg) -> Model
  match msg
    Edited { text }:
      let query = text.trimmed().to_string()
      if query.is_empty():
        cancel_latest("notes.search")
        return init()
      let notes = ["First ferry", "Garden", "Coffee"]
      perform_latest<Msg>("notes.search") do:
        time::sleep(300i64)
        Msg::Found { titles: notes.filter((title) => title.contains(query)) }
      Model { query: text, results: [], pending: true }
    Found { titles }:
      Model { query: model.query, results: titles, pending: false }

fn view(model: Model) -> Html
  let status = if model.pending: "Searching…" else: model.results.join(separator: ", ")
  <section>
    <label>Find a note
      <input value={model.query}
        on_input={(event) => Msg::edited(text: event.value)} />
    </label>
    <p>{status}</p>
  </section>

pub fn main(): (AppRuntime, time::Sleep) -> void
  run(init: init, update: update, view: view)
```

The application can replace the filter with an ordinary function or a locally handled trait such as `with Notes = notebook`. Only an operation provided across the host boundary needs a published capability and grant. If a service uses the network, the service chooses the transport and its entry declares the actual requirement. Expected failures belong in messages, usually as a `Result`.

The message argument on `perform_latest<Msg>` selects the mailbox for the whole union. A closure that constructs only `Found` can otherwise infer the narrower variant. The same distinction matters when mapping a child's messages into its parent.

### Scheduling decisions

| Operation | Contract |
| --- | --- |
| Return a model | No work requested. |
| `dispatch` | Queue a message after commit. Never re-enter update synchronously. |
| `perform` | Start independent work after commit. Deliver one result. |
| `perform_latest` | Replace pending work with the same scoped key. Invalidate the previous token before requesting cancellation. |
| `cancel_latest` | Invalidate the scoped key, including an answer already queued. A missing key is harmless. |
| Delay or batch | Sleep in a task. Make several requests in source order. Chain dependent actions in one task. |

This is option C. Returning a typed job union and interpreting it later would make transitions easy to inspect, but duplicate the work of the type system for every app and for every parent that embeds it. Storing arbitrary effectful closures inside a nominal command instead would need to preserve their effect rows through storage, batching and mapping. We can avoid both costs by forwarding work directly to [task::spawn](../../packages/std/src/task.voyd) and holding the child at a commit barrier. Only task handles, fixed messages and closed delivery functions need storage. See [effect inference](../architecture/decisions/effects.md).

A search for “f” followed by “fe” invalidates the first timer. Another edit during the provider call cancels that request. If the provider ignores cancellation or its result already reached the queue, the token check still discards it. Cancellation cannot undo a write already accepted by a remote service. Serialize dependent writes or give them application-level request IDs.

## Views and composition

`std::vx::all` exposes the [application API](../../packages/reference/docs/language.md#vx-reference) and the `markup` provider. The provider owns all tag constructors and converts text, scalars and arrays of nodes with `markup::child`. Applications use `sub` for sources, `event` for payloads and options, `css` for styling and `schedule` for explicit transition effects. The runtime keeps listener tables, event snapshots and subscription records internal.

- Use one `Html` type for static and interactive markup. The public alias fixes the payload to a Voyd callback binding. The host-facing `portable::Html<M>` representation still supports serializable data messages. Use `portable::snapshot` for a static export to JavaScript.
- Let the attribute signature determine the type of an event argument. Register `on_click={() => Msg::clear()}` or `on_input={(e) => Msg::edited(text: e.value)}`. Keep options separate, for example `submit_options={event::options(prevent_default: true)}`.
- A message constructor produces data. The library defines [`Messages`](../../packages/std/src/vx/messages.voyd) as a derivation template. `@derive(Messages)` generates methods such as `Msg::edited(text: value)` that call `messages::post<Msg>` with that data. Applications can use `Post` as a domain type.
- Preserve deferred callback effects as they travel through factory results, recursive child lists, mutable arrays and frame dictionaries. The checker rejects unhandled destinations at `run`. `map_view<A, B>` handles `messages::Post<A>` locally and forwards each mapped message under `messages::Post<B>`, in order with any direct parent posts.
- Use familiar controls and labels at the rendering boundary. Components expose application actions such as `on_choose`. Another toolkit can bind these actions to its own controls. [The host protocol](../../packages/reference/docs/language.md#implement-a-ui-host) carries typed values, frame identities and slots. The browser implements HTML semantics, navigation and optional services. Keep DOM references out of application state and event snapshots.
- Map a child's view, subscription and scheduled answers to parent messages. Key task and subscription identities by mount and child path. Removing a child retires its input routes and cancels its work. Reopening it creates a fresh lifetime. Keep shared state explicit. Local component state initializes once per keyed identity and survives reorder. Its lifetime ends when the identity disappears.
- Keep views and subscription descriptions pure. Install `messages::Post<M>` while delivering a handler. Its other effects propagate to the caller. Use ordinary value snapshots. Never hold mutable access or a `Ref.update` guard across a suspension or a call into user code.

## Runtime contract

[The existing adapter](../../packages/vx-dom/src/app-runtime.ts) calls separate exports with a JavaScript-owned model. Each [entry call](../../packages/js-host/README.md#run-an-entry-point) creates a new instance. A task handle belongs to one run. A single managed run lets private state, closures and attached tasks outlive a redraw, at the cost of keeping an instance alive per mount. A worker can isolate compilation and execution.

1. Call `init` once. A single owner waits for input. Use one bounded FIFO for controls, subscriptions, scheduled messages and task completions. Coalesce only explicitly lossy signals. Surface overflow.
2. Decode input using its original frame and slot. Retain old handler tables until earlier events have drained. Two rapid clicks must both count across a redraw. Preserve a newer queued edit and keep focus when moving a keyed editor. Drop obsolete child and task tokens.
3. Collect the posts from one handler before running any update. An empty batch skips the frame. Apply each update to the preceding model in the same scheduling scope. Compute bindings and subscriptions once from the final model. Validate before DOM mutation. Commit the frame, reconcile listeners, then release scheduled actions. Rejected frames start no application work. Abort and report a partial DOM failure. The host cannot roll back arbitrary browser effects.
4. Preserve declaration order for starting work and arrival order for independent results. Observe success, cancellation and panic. Report unexpected errors through the mount and release resources. Never replay partially executed work.
5. Close intake on disposal, remove listeners, cancel tasks, release pending waits and discard tables. Provide idempotent disposal and an awaitable outcome. Cooperative cancellation needs a suspension point. Hosts can also enforce worker limits.

### Browser services

The core `Ui` grant presents validated frames, receives events and coordinates tasks. Publish separate grants for privileged browser services. Static render permissions confer no live browser access. The standard browser host accepts explicit opt-ins. Application services can use scoped implementations with deterministic substitutes in tests.

A preference loader can declare `fn load(): StorageRead -> String`. A settings screen that also saves uses `pub fn main(): (AppRuntime, Storage) -> void`. `Storage` combines `StorageRead & StorageWrite`. Install the two traits separately. Apply the same split to clipboard access and to measuring text versus drawing a canvas. `Routing` combines `LocationRead & Navigation` and leaves `ExternalNavigation` explicit. Keep `Document`, `Channels` and `Ui` cohesive.

`AppRuntime` combines `Ui & TaskRuntime`. A helper that stages work without posting a message uses `schedule::Work`. A helper that schedules a message uses `schedule::Task<Msg>`. Callback effects flow through an open row. Delay adds only `time::Sleep`.

| Area | Responsibilities |
| --- | --- |
| Subscriptions | Describe intervals, keyboard, visibility, connectivity, window focus, resize, animation frames, media queries, location, storage and broadcast channels from the current model. Batch and map. Diff by scoped key and configuration. Keep resources when only a decoder changes. Reject duplicate identities. |
| Routing | Read the initial location. Push, replace, change a hash, traverse history and open external links. Emit one change per navigation. Preserve ordinary links, modified clicks and downloads. Parse routes in Voyd. |
| Document and storage | Title, focus, selection, scrolling, clipboard, local and session storage. Resolve element references inside the mount after commit. Return failures for unavailable resources and lost permission or user activation. |
| HTML and forms | Semantic tags, images, labels, controlled values, selection, classes, computed attributes and structured styles. Generate helpers and policy from the [same source](../../packages/vx-dom/src/policy.ts). Validate URLs and attributes on both hosts. |
| Canvas | Typed draw data, paths, transforms, compositing, metrics, pointer capture and animation. Validate before painting. Balance saved state. Use CSS pixels and scale by pixel density. |

### Transport and rendering

Keep the [Wasm ABI](../architecture/wasm-abi.md), [typed data boundary](../architecture/data-interop.md), `voyd.std.vx.render` and version 1 hydration decoder stable. Allocate new operation IDs. Use a separate version 2 presentation with preorder nodes, child counts and data-only handler slots. Send only populated attributes and nondefault event options. Validate structure, bounds, identities, tags, event combinations and options before patching. Keep full frames until measurements justify incremental transport.

| Mode | Ownership |
| --- | --- |
| Static generation | Pure `render_static` for fragments, `render_document` for complete pages. No listeners or startup actions. Only legacy Wasm calls require `--grant vx.render`. |
| Server interaction | Existing version 1 frames and external message dispatch, as in [Reading Room](../../examples/reading-room/README.md). Validate every submitted message on the server. |
| Client application | One managed run per mount. Browser input and presentation data cross the boundary. Models and callbacks stay in the instance. |
| Hydrated application | Server projects an initial view and a versioned public seed. A restore entry builds fresh bindings and subscriptions. Preserve early edits. Report mismatches. Never repeat cold startup mutations or expose private model fields. |

### Static pages

The [Voyd renderer](../../packages/std/src/vx/render.voyd) writes a tree into one growing UTF-8 buffer. Text and quoted attributes copy spans between ASCII escapes in one pass. A fragment shares its parent's key set, selection and leading-newline state. This preserves the behavior of flattened siblings without building a second normalized tree. Only controls that compare adjacent text need a temporary buffer. An invalid tree returns an error and never publishes partial output. Nesting is bounded at 256 levels below the root, counting fragments.

Use `render_static(tree)` for any `Html`, including a view whose bindings contain closures. It checks event names and placement without reading the payload. Keep `markup::without_events` for projection and `markup::static_html` for checking that a tree already has no listeners. Use `render_document(page)` for a [complete document](../../packages/reference/docs/language.md#document-elements). An ordinary `Html` lets existing components, inferred children, arrays and fragments compose directly. A wrapper type alone would still allow invalid children through the public `Html::Element` constructor. Checking one root, head order, metadata, title contents and body policy at the rendering boundary also protects manually built trees. Document constructors return `Html` and don't add tags to the interactive DOM policy.

The [element policy](../../packages/vx-dom/src/policy.ts) supplies the common allowlists. Run `npm run generate:vx` and `node scripts/native/abi.mjs` after changing it. The [shared cases](../../tests/integration/fixtures/vx/static.voyd) compare exact output or rejection in Voyd and both legacy hosts. Error wording depends on the renderer. A few implementation boundaries matter.

- The [URL check](../../packages/std/src/vx/url.voyd) uses the same HTTPS base and [URL parsing rules](https://url.spec.whatwg.org/) for scheme detection, slash handling, authorities and numeric hosts. It checks the parsed scheme and escapes the original input. Validation does not verify a resource's origin or contents.
- For international hosts, [Voyd](../../packages/std/src/vx/idna.voyd) uses [generated character classes](../../scripts/vx-hosts.mjs) for [domain mapping and validity](https://www.unicode.org/reports/tr46/), [canonical order and composition](https://www.unicode.org/reports/tr15/), [bidirectional labels](https://www.rfc-editor.org/rfc/rfc5893#section-2), [joiners](https://www.rfc-editor.org/rfc/rfc5892#appendix-A) and [Punycode](https://www.rfc-editor.org/rfc/rfc3492#section-6.2) in mixed hosts. Only distinctions that affect validation are retained. This code cannot supply a normalized hostname for display, comparison or access control. The ordinary relative URL path never consults the tables.
- Regenerate with `node scripts/vx-hosts.mjs` when updating Unicode. We used Node 26.15.1 with Ada 4.1.1 and Unicode 17.0. The generator refuses an older parser that skips direction checks on other labels. As an extra check we wrapped the 6,389 source names from the [Unicode 17 test data](https://www.unicode.org/Public/17.0.0/idna/IdnaTestV2.txt) in HTTPS URLs. Voyd and Node 26.15.1 agreed on acceptance, both with those names alone and with an extra `.é` suffix. This compares VX link validation with a particular host. It does not test the output of a general IDNA converter.
- URL libraries differ. Voyd, Rust and Node 26.15.1 reject `https://0a.א/`, which Node 26.15.0 with Ada 4.0.0 accepts. Rust accepts the nested encoded prefix in `https://xn--xn---epa.é/` which both Node versions and Voyd reject. Both Node versions accept some malformed all-ASCII labels such as `https://xn--a/` that Rust rejects. Voyd follows Node's ASCII path on that example. Use canonical domain names for interoperability.
- CSS declaration names use JavaScript's whitespace rules. The legacy Rust host also trims U+0085 and leaves U+FEFF intact, while JavaScript does the reverse. All three restrict values to the same narrow ASCII set.
- JSON depth limits and the requirement for portable message values still apply when using the legacy wire interface. A previously compiled module continues to request `voyd.std.vx.render` on `voyd.std.vx`. Recompile to remove the host call, then drop the `vx.render` grant.

Voyd could eventually serve as the reference implementation for hosts that already have a tree in a guest. A host holding a JavaScript object or Rust value would need to instantiate or retain another module and transfer the tree back into it. Hydration and patching still require a checked, normalized tree. Keep those existing paths and share policy and tests until measurements justify another crossing.

### Nested server-rendered pages

The [SSR starter](../../apps/cli/templates/vx-ssr/src/site.voyd) shares a derived route union, a flat union of public page records and a page hierarchy between server and browser. Each node matches a whole prefix of the request pathname. Only a complete branch can render. A server-only registry pairs each page with a typed loader. It runs the active loaders in parent-first order. The public document contains a location and the ordered records. VX checks the response against the requested URL and branch before accepting it.

Views compose from leaf to root. A parent places its outlet and may wrap the result in a separate layout. A child owns its event and task scope even when rendered inside a parent. A retained path keeps its model across query changes, refreshes and descendant visits. Leaving a page retires its work. The ordinary `CurrentLocation` trait supplies the same decoded query parameters during loading and rendering without browser access.

Navigation runs as a latest-only task. The visible pages remain interactive until the next document is ready. The [reference](../../packages/reference/docs/language.md#serve-interactive-pages) covers history recovery, optimistic writes, revalidation and the server import boundary.

### Publishing the journal

The [static blog walkthrough](../../packages/reference/docs/language.md#build-a-static-blog) follows the shipped starter. The [journal](../../apps/cli/templates/vx-static/src/journal.voyd) supplies the content, filenames and layout. The [entry points](../../apps/cli/templates/vx-static/src/main.voyd) pass the journal’s `Site` to a [project-local publisher](../../apps/cli/templates/vx-static/src/lib/site.voyd). It accepts complete documents, keeps its page records private and checks every route and document before changing output. A separate Vite step owns CSS and public assets. The Vite development plugin serializes rebuilds, coalesces saves and reloads after success. A duplicate slug or invalid URL leaves the old development pages available.

The generator refuses collisions with unowned files. A versioned manifest records the union of old and new names before publishing new pages. It skips unchanged pages, renames a temporary sibling over each changed file and only then removes obsolete pages and narrows the manifest. A failed write can leave a mix of generations. The union lets the next run account for both sets. Reserve the temporary name, trust the manifest and use a single writer. Make a fresh build directory when [migrating](../../packages/reference/docs/language.md#migrate-an-earlier-static-starter) from the old JavaScript builder.

`fs::Write` groups writes, creation, rename and removal. The static publisher uses `fs::Fs` because it also reads existing pages. The [standard grants](../../apps/cli/README.md#scoped-file-access) authorize individual operations on exact paths or globs. The `fs.read`, `fs.write` and `fs` groups accept a directory or a recursive `/**` scope. The starter selects a named policy for each command and restricts writes to its staging file. Rename permits replacement and checks both names in the same directory. Node pins the parent in a private helper process. The Unix native host uses directory-relative operations. A concurrent change to a leaf between its type check and the OS operation is still possible. These primitives belong in `std::fs`. The manifest and slug policy stay in the starter.

### Static rendering measurements

We recorded the [baseline](../../apps/benchmarks/results/vx-static/before.json) at `c6c2a73ce7e0` before editing the renderer. The [paired report](../../apps/benchmarks/results/vx-static/README.md) compares the same modules with `08bf8f562a2d` on an Apple M5 Ultra, Node 26.15.1 and Wasmtime 51.0.0. The [opt-in commands](../../tests/performance/README.md#static-vx-rendering-and-site-builds) verify output and alternate execution order. Each cell shows median / p95 milliseconds.

| Workload | Original | Pure rendering or new starter |
| --- | ---: | ---: |
| Node, typical article | 0.14 / 0.23 | 0.06 / 0.07 |
| Node, 10,000 elements | 148.16 / 160.48 | 23.63 / 32.05 |
| Wasmtime, 10,000 elements | 726.61 / 728.82 | 125.21 / 128.00 |
| 1,000 pages from compiled Wasm, no CSS | 153.04 / 160.19 | 277.08 / 287.49 |
| 1,000 pages, full npm build with Binaryen | 1,964.69 / 2,038.77 | 2,075.55 / 2,107.98 |
| 1,000 pages, full npm build with each starter's defaults | 1,964.69 / 2,038.77 | 772.71 / 782.79 |

The optimized fragment module grew from 207,747 to 331,904 bytes. Cold Node latency for a paragraph rose from 5.88 to 7.15 ms. At 10,000 rows the old grant sent about 2.08 MB of JSON and returned 721 KB of HTML. Direct rendering removes both transfers. The starter previously used a separate path, exporting typed trees to JavaScript. In the new generator, publishing and checking files took 219 ms of the 277 ms median for 1,000 pages. A rebuild with unchanged content wrote zero bytes. The default build is faster primarily because a one-time generator run can skip Binaryen. The browser receives only the generated pages, CSS and assets.

### Measurements

The [opt-in benchmark](../../tests/performance/README.md#vx-browser-adapter) uses equivalent optimized views and updates under the managed and portable adapters. One local sample on Node 26.15.1 and Happy DOM gave these times in milliseconds. The last column measures the first tree or presentation serialized as JSON. It estimates data volume independently of the binary ABI. Browser layout and paint are outside this benchmark.

| Mode | Keyed buttons | First render p50 / p95 | Reversal p50 / p95 | JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| Managed | 1 | 0.48 / 0.62 | 0.20 / 0.29 | 342 |
| Portable | 1 | 0.14 / 0.39 | 0.15 / 0.27 | 287 |
| Managed | 1,000 | 11.97 / 12.24 | 12.96 / 13.68 | 199,821 |
| Portable | 1,000 | 17.60 / 18.75 | 18.69 / 20.05 | 185,777 |

The first managed implementation sent every attribute and event option. Omitting absent values brought the JSON estimate down from 314,821 bytes. The click listener now identifies its snapshot as `pointer`, which adds two bytes per listener to the JSON estimate compared with the former `fixed` binding. All 100 disposal cycles finished with zero live tasks, pending continuations, listeners, subscriptions, retained frames and queued inputs.

#### Posting versus returning a message

The same 1,000-button reversal ran on the [baseline with V-539](https://github.com/voyd-lang/voyd/commit/98f86dd02eb4) and the [posting runtime](https://github.com/voyd-lang/voyd/commit/33dce2605ffb). Each cell shows median / p95 milliseconds. [Chrome](../../tests/performance/scripts/vx-browser.mjs) measured 240 updates per version after warmup, with only `main` exported. The layout timer excludes paint and compositing.

| Measurement | Return one message | Post one message |
| --- | ---: | ---: |
| Chrome 159, click to idle | 6.4 / 8.1 | 6.4 / 8.5 |
| Chrome 159, forced layout alone | 2.9 / 4.6 | 2.9 / 4.3 |
| Chrome 159, click through layout | 9.5 / 11.9 | 9.4 / 11.9 |
| Node 26.15.1 with Happy DOM, click to idle | 13.14 / 13.92 | 13.28 / 13.98 |

The managed frame remained 199,821 bytes when serialized to JSON. These samples show similar single-message latency. They do not measure the savings from combining multiple posts into one render. The [delivery tests](../../tests/integration/src/vx-managed.test.ts) check the number of frames for empty and multi-message events.

#### Cost of a 1,000-button reversal

We compared the [profiled implementation](https://github.com/voyd-lang/voyd/tree/583f358106ac2589e0ebcbed9c2871e38f6c5e95) with the optimized one on the same machine. Both builds ran first and second. Each measurement covers six fresh mounts, 10 warm-up clicks per mount and 240 measured clicks in total. Every click reverses all 1,000 keys. The benchmark checks that the clicked button moves to the other end and that each mount retains one frame and 1,000 listeners.

| Managed workload | Before p50 / p95 (ms) | After p50 / p95 (ms) |
| --- | ---: | ---: |
| Happy DOM, click to idle | 22.77 / 26.92 | 12.55 / 15.14 |
| Chrome 159, click to idle | 13.4 / 14.8 | 6.2 / 7.7 |
| Chrome 159, click through forced style and layout | 16.4 / 18.3 | 9.1 / 11.8 |
| Chrome 159, only `main` exported, click to idle | 13.7 / 15.6 | 6.1 / 7.4 |

With lambda handlers and only `main` exported, a follow-up Chrome 159 run measured 6.2 / 8.0 ms to idle and 9.2 / 11.6 ms through layout across 240 reversals.

The [browser benchmark](../../tests/performance/README.md#measure-a-managed-app-in-chrome) exercises the last case. Style and layout took another 2.9 ms at the median in both builds. Each combined duration comes from one click. These measurements exclude paint and compositing. The paired runs use a bundled adapter in both hosts and more warm-up clicks than the short Node benchmark above.

Three initial [CPU profiles](../../tests/performance/README.md#profile-a-managed-reversal) in Happy DOM attributed 46.5% of samples to guest frame construction and transfer, compared with 19.5% for DOM reconciliation. We measured the individual phases again in separate runs with timers. Each cell below is an independent median in milliseconds.

| Work | Chrome before | Chrome after | Happy DOM before | Happy DOM after |
| --- | ---: | ---: | ---: | ---: |
| Resume the application, build the view and flatten the frame | 2.8 | 2.0 | 3.30 | 2.26 |
| Read and check host arguments | 6.1 | 2.4 | 10.33 | 3.24 |
| Decode the presentation | 1.0 | 0.2 | 1.49 | 0.27 |
| Normalize renderer input | 0.7 | 0.3 | 1.29 | 0.63 |
| Reconcile nodes, attributes and event bindings | 2.1 | 0.9 | 6.39 | 5.51 |

The largest saving came from the [host bridge](../../packages/js-host/src/runtime/bridge.ts). It prepares field readers once per Wasm instance and copies records, arrays, tagged variants and optional fields directly into checked host values. Effect arguments get the same reader even if `main` returns `void`. Older modules without the accessor and values with custom conversions keep the graph reader.

[Frame construction](../../packages/std/src/vx/wire.voyd) indexes handler slots during the existing traversal. Generated element builders skip absent handlers before constructing their callbacks. It checks the common absent case first for listeners and attributes. The [renderer](../../packages/vx-dom/src/dom.ts) tracks the first unplaced sibling during reordering and updates a single text child in place. Validation still finishes before DOM mutation.

## Acceptance

Follow [test ownership](../testing/ownership.md). Use runnable, checked examples for the reference. Keep the existing adapters available during migration. Exercise debug and optimized builds, Node, workers, real browsers and native static rendering.

- Render the same article alone and inside unrelated views. Reject incompatible messages and unsafe HTML. Keep static and server-driven examples working.
- Mount a counter and a picker. Check bursts, retained handlers, rejected frames and repeated disposal. Measure first render, update latency, transport size and retained resources for small and large trees.
- Exercise debounced notes with a deterministic clock, stale results, cancellation during a wait, task failure and an unchanged interval across renders.
- Reorder, remove and reopen keyed children with overlapping work keys. Hydrate an edited field without repeating initialization.
- Use the managed starter and playground. Exercise a wiki, navigation, keyboard controls, focus, storage, permission failures and pointer-driven canvas drawing. A rejected draw frame leaves previous pixels intact.
