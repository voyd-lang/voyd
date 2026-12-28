# Restore VX as an Elm-inspired application framework

**Decision** — Adopt a single managed Voyd run per mounted application and use scoped effects to schedule work. Keep static rendering, server-driven interaction and the JavaScript-owned adapter available independently. See the [VX guide](../../packages/reference/docs/language.md#html-and-vx) for usage.

The [earlier framework](https://github.com/voyd-lang/voyd/blob/4d3996b095fb14c45f5d8d9c439ddca9c665721a/packages/reference/docs/vx.md) is the feature baseline. We want to recover the applications people could build with it. Existing version 1 hydration, renderer grants and HTML values must continue to work. Older compiler hooks and command payloads are outside that compatibility promise.

## The application boundary

A model holds state. A message represents something that happened. The application defines `init`, `update`, `view` and, when needed, `subscriptions`. Both initialization and update return a model. A transition can request future messages through ordinary Voyd functions. The runtime owns the loop, event ordering, child tasks and cleanup.

A counter can keep its existing [functions](../../packages/reference/examples/counter.voyd) and add an entry point.

```voyd
use std::task::TaskRuntime
use std::vx::app::{ Ui, run }

pub fn main(): (Ui, TaskRuntime) -> void
  run(init: init, update: update, view: view)
```

Use `run` for fixed messages in `Html<Msg>`, `run_input` for an existing third `VxInput` argument and `run_view` for typed decoders in `View<Msg>`. Pass callbacks directly to the runner so their effect requirements survive specialization. There is no extra program record to construct or job type to keep in sync. An ordinary console entry retains its meaning. The browser adapter explicitly starts the managed entry.

### Debounced search

A notes app captures the current query and a snapshot of the notes. Updating the model immediately keeps the field responsive. After 300 ms without another edit, the task sends the matches to the same update function.

```voyd
use std::task::TaskRuntime
use std::time
use std::vx::all
use std::vx::app::all

obj Model { query: String, results: Array<String>, pending: bool }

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

fn view(model: Model) -> View<Msg>
  let status = if model.pending then: "Searching…" else: model.results.join(separator: ", ")
  <section>
    <label>Find a note
      <input value={model.query}
        on_input={input_message<Msg>((event) => Msg::Edited { text: event.value })} />
    </label>
    <p>{status}</p>
  </section>

pub fn main(): (Ui, TaskRuntime, time::Time) -> void
  run_view(init: init, update: update, view: view)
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

- Keep `Html<Msg>` as a portable tree. The static starter uses `PageHtml = Html<void>`. Existing `Html<String>` remains valid. Generic helpers work in unrelated parents. Map concrete messages with `map_html`, preserving structure and keys. Check that a tree has no listeners before reusing a stored static value with another message type. A click can carry a `void` message.
- Use contextual types, then argument evidence, for markup. An unannotated message-independent component should work in unrelated parents when its body can be checked independently of the message type. Keep inference in semantics, including component discovery. Never infer a message type from the spelling of a text node. Require explicit types where evidence is ambiguous. Cover independent element libraries and editor behavior.
- A live `View<Msg>` is `Html<Binding<Msg>>`. Fixed messages and typed event decoders share a tree. Event options such as default prevention, propagation, capture, passive listening and pointer capture travel with the binding. The main thread must apply them during the native event. The runtime decodes a snapshot of the relevant fields. Closures stay in Voyd.
- Map a child's view, subscription and scheduled answers to parent messages. Key task and subscription identities by mount and child path. Removing a child retires its input routes and cancels its work. Reopening it creates a fresh lifetime. Keep shared state explicit. Local component state initializes once per keyed identity and survives reorder. Its lifetime ends when the identity disappears.
- Keep views, decoders and subscription descriptions free of host effects. Use ordinary value snapshots. Never hold mutable access or a `Ref.update` guard across a suspension or a call into user code.

## Runtime contract

[The existing adapter](../../packages/vx-dom/src/app-runtime.ts) calls separate exports with a JavaScript-owned model. Each [entry call](../../packages/js-host/README.md#run-an-entry-point) creates a new instance. A task handle belongs to one run. A single managed run lets private state, closures and attached tasks outlive a redraw, at the cost of keeping an instance alive per mount. A worker can isolate compilation and execution.

1. Call `init` once. A single owner waits for input. Use one bounded FIFO for controls, subscriptions, scheduled messages and task completions. Coalesce only explicitly lossy signals. Surface overflow.
2. Decode input using its original frame and slot. Retain old decoder tables until earlier events have drained. Two rapid clicks must both count across a redraw. Preserve a newer queued edit and keep focus when moving a keyed editor. Drop obsolete child and task tokens.
3. Compute the candidate model, bindings and subscriptions. Validate before DOM mutation. Commit the frame, reconcile listeners, then release scheduled actions. Rejected frames start no application work. Abort and report a partial DOM failure. The host cannot roll back arbitrary browser effects.
4. Preserve declaration order for starting work and arrival order for independent results. Observe success, cancellation and panic. Report unexpected errors through the mount and release resources. Never replay partially executed work.
5. Close intake on disposal, remove listeners, cancel tasks, release pending waits and discard tables. Provide idempotent disposal and an awaitable outcome. Cooperative cancellation needs a suspension point. Hosts can also enforce worker limits.

### Browser services

The core `Ui` grant presents validated frames, receives events and coordinates tasks. Publish separate grants for privileged browser services. Static render permissions confer no live browser access. The standard browser host accepts explicit opt-ins. Application services can use scoped implementations with deterministic substitutes in tests.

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
| Static generation | Escaped HTML via `render_static`, `--grant vx` or the static starter. Project a live tree to portable HTML explicitly. No listeners or startup actions. |
| Server interaction | Existing version 1 frames and external message dispatch, as in [Reading Room](../../examples/reading-room/README.md). Validate every submitted message on the server. |
| Client application | One managed run per mount. Browser input and presentation data cross the boundary. Models and callbacks stay in the instance. |
| Hydrated application | Server projects an initial view and a versioned public seed. A restore entry builds fresh bindings and subscriptions. Preserve early edits. Report mismatches. Never repeat cold startup mutations or expose private model fields. |

### Measurements

The [opt-in benchmark](../../tests/performance/README.md#vx-browser-adapter) uses the same optimized view and update under both runners. One local sample on Node 26.15.1 and Happy DOM gave these times in milliseconds. The last column measures the first tree or presentation serialized as JSON. It estimates data volume independently of the binary ABI. Browser layout and paint are outside this benchmark.

| Mode | Keyed buttons | First render p50 / p95 | Reversal p50 / p95 | JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| Managed | 1 | 0.64 / 0.86 | 0.27 / 0.40 | 340 |
| Portable | 1 | 0.25 / 0.39 | 0.27 / 0.47 | 287 |
| Managed | 1,000 | 20.93 / 33.02 | 24.58 / 35.03 | 197,821 |
| Portable | 1,000 | 70.05 / 197.49 | 72.32 / 107.29 | 185,777 |

The first managed implementation sent the full attribute record and all event options. At 1,000 buttons the median reversal took 75.05 ms and the JSON estimate was 314,821 bytes. Omitting absent values cut both costs. A large reorder still exceeds a 60 Hz frame budget. Profile representative browser workloads before adding a second reconciliation protocol. After each of 100 disposal cycles, the adapter reported zero live tasks, pending continuations, listeners, subscriptions, retained frames and queued events.

#### Cost of a 1,000-button reversal

Three [CPU profiles](../../tests/performance/README.md#profile-a-managed-reversal) sampled 200 managed reversals each, after 20 warm-up clicks in a fresh process. The median click reached idle in 23.2–23.4 ms on Node 26.15.1 with Happy DOM. Each sample belongs to a single phase. Garbage collection is reported separately.

| Phase | Share of CPU samples |
| --- | ---: |
| Build the presentation and listener table in Wasm | 5.8% |
| Read the WasmGC values into JavaScript | 22.0–22.4% |
| Convert the arguments to typed host values | 18.4–18.5% |
| Decode and normalize the frame | 11.4–11.5% |
| Reconcile keyed nodes and bindings | 19.3–19.7% |
| Resume the application and build the view | 6.4–6.6% |
| Garbage collection | 10.7–10.8% |
| Host replies, scheduling and unclassified samples | 5.3–5.5% |

The [host argument reader](../../packages/js-host/src/runtime/host-call.ts) unpacks a graph and then walks it again to construct the typed values. Together with guest frame construction, those steps took about 46% of samples. A useful next experiment is to construct the checked host representation in one pass, including union variants and optional fields. Preserve the current validation and error paths.

A separate headless Chrome 159 run measured 200 clicks on the same view. The median click reached idle in 14.2 ms. Forcing style and layout afterward took another 2.9 ms at the median. These timings exclude paint and compositing. A trace with timers around the individual calls measured 6.2 ms for the two host conversions and 2.1 ms for DOM reconciliation at the median.

## Acceptance

Follow [test ownership](../testing/ownership.md). Use runnable, checked examples for the reference. Keep the existing adapters available during migration. Exercise debug and optimized builds, Node, workers, real browsers and native static rendering.

- Render the same article alone and inside unrelated views. Reject incompatible messages and unsafe HTML. Keep static and server-driven examples working.
- Mount a counter and a picker. Check bursts, retained handlers, rejected frames and repeated disposal. Measure first render, update latency, transport size and retained resources for small and large trees.
- Exercise debounced notes with a deterministic clock, stale results, cancellation during a wait, task failure and an unchanged interval across renders.
- Reorder, remove and reopen keyed children with overlapping work keys. Hydrate an edited field without repeating initialization.
- Use the managed starter and playground. Exercise a wiki, navigation, keyboard controls, focus, storage, permission failures and pointer-driven canvas drawing. A rejected draw frame leaves previous pixels intact.
