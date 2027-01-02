# VX

VX ships with Voyd. Import `pkg::vx::static::all` for a page or
`pkg::vx::all` for an interactive application. No package installation
or host permissions are needed to render HTML.

```voyd
use pkg::vx::static::all

pub fn main(): () -> Result<String, String>
  let title = "Salt & Pine"
  render_static(<article><h1>{title}</h1></article>)
```

The result contains `<article><h1>Salt &amp; Pine</h1></article>`. Use
`render_document` for a complete page with a doctype. See the
[article](../reference/examples/article.voyd) and
[static blog](../reference/docs/language.md#build-a-static-blog).

The new `static` and `tree` module paths are **unstable**.

| Import | What it provides |
| --- | --- |
| [`pkg::vx::static::all`](src/static.voyd) | The markup provider, `Html`, fragments, CSS, event options and pure rendering. |
| [`pkg::vx::tree`](src/tree.voyd) | Data trees parameterized by the caller's message type. |
| [`pkg::vx::portable`](src/portable.voyd) | Convert a view to data, take an inert snapshot or attach a serializable message. |
| [`pkg::vx::all`](src/pkg.voyd) | The static API plus the [application loop](src/app.voyd), components, routing, browser, canvas and [server-rendered pages](src/ssr.voyd). |

On a `tree::Html<M>` value, `view.map_messages(transform)` converts every
stored message. Use `view.filter_map_messages(convert)` when a conversion
can return `None` to drop a listener. Both preserve child order and keys.
For a live view, `map_view` applies the conversion when a message is posted.
See [portable frames](../reference/docs/language.md#portable-frames).

In a managed application, `@derive(Messages)` on a message union generates
senders such as `Msg::save()`. Declare `AppRuntime` on the entry and add
only the [services](../reference/docs/language.md#mount-an-application)
it uses. For example, `browser::StorageRead` reads preferences and
`canvas::CanvasDraw` paints. Each service also needs a grant from the host.

Start with the [counter](../reference/examples/counter.voyd), then see the
[VX reference](../reference/docs/language.md#vx-reference) and
[DOM adapter](../vx-dom/README.md). The [element policy](../vx-dom/src/policy.ts)
drives tag constructors, attributes, rendering and wire encoding. Run
`npm run generate:vx` after changing that policy.
