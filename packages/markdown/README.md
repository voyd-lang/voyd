# Markdown for Voyd

The host parses GitHub Flavored Markdown into a typed array of text and element nodes. A Voyd program can inspect that array directly or convert it to a VX view. The renderer handles headings, links, tables, code blocks, blockquotes, task lists and inline formatting.

## Run a program

Save this as `main.voyd` in a project with `@voyd-lang/markdown` installed.

```voyd
use pkg::markdown::{ StaticHtml, to_static }

pub fn main() -> StaticHtml
  to_static("# Hello")
```

Grant the renderer explicitly when running the program.

```sh
voyd --run --allow-adapter voyd:markdown/renderer@2 main.voyd
```

The result contains a `Text` node for “Hello” followed by an `Element` node for `h1`. Each element consumes the preceding `child_count` complete subtrees in order. This flat format allows multiple top-level nodes and prevents cycles.

## Render a view

Save the view in `view.voyd`. The `markdown` import supplies the `<Markdown>` element. It takes a string and produces a subtree without event handlers. To reuse an already parsed document, call `from_static<Msg>(nodes)` with your view's message type.

```voyd
use pkg::markdown::markdown
use std::vx::all

pub fn view(source: String) -> Html<i32>
  <article><Markdown source={source} /></article>
```

In Node, provide the adapter when invoking the compiled view.

```js
import { createSdk } from "@voyd-lang/sdk";
import markdown from "@voyd-lang/markdown/adapter";
import { renderNodeToString } from "@voyd-lang/vx-dom";

const program = await createSdk().compile({ entryPath: "view.voyd" });
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
const tree = await program.run({
  entryName: "view",
  args: ["# Hello"],
  adapters: [markdown],
});
console.log(renderNodeToString(tree));
// <article><h1>Hello</h1></article>
```

Raw HTML becomes text. The adapter permits relative links and HTTP, HTTPS, mail and telephone links. A disallowed link retains its label. Images become links using their alt text, so rendering never fetches image data. VX validates the tree and escapes text and attributes before writing HTML.

The parser runs synchronously in the host. It rejects inputs over 1,000,000 UTF-16 code units, output over 50,000 nodes and nesting beyond 48 elements with a `RangeError`. These bounds do not guarantee a time budget. An application processing untrusted documents should enforce its own size and execution limits.

## Maintain the package

The `@external` declaration in `src/external.voyd` defines the `voyd:markdown/renderer@2` contract. Regenerate its TypeScript, JSON and WIT representations from the repository root after a signature change.

```sh
npm run generate --workspace @voyd-lang/markdown
npm run build --workspace @voyd-lang/markdown
npx vitest run packages/markdown/host tests/integration/src/markdown.test.ts
```
