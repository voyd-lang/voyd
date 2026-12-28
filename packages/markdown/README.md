# Markdown for Voyd

One portable WebAssembly component parses GitHub Flavored Markdown into a typed array of text and element nodes on Node, in browsers and on native Wasmtime. A Voyd program can inspect that array directly or convert it to a VX view. The renderer handles headings, links, tables, code blocks, blockquotes, task lists and inline formatting.

## Run a program

Save this as `main.voyd` in a project with `@voyd-lang/markdown` installed.

```voyd
use pkg::markdown::{ StaticHtml, to_static }

pub fn main() -> StaticHtml
  to_static("# Hello")
```

Grant the renderer explicitly when running the program.

```sh
voyd run main.voyd --grant external:voyd:markdown/renderer@2::to_static
voyd run main.voyd --runtime native --grant external:voyd:markdown/renderer@2::to_static
voyd build main.voyd --target native --aot --include-adapter voyd:markdown/renderer@2
./build/main --grant external:voyd:markdown/renderer@2::to_static
```

The result contains a `Text` node for “Hello” followed by an `Element` node for `h1`. Each element consumes the preceding `child_count` complete subtrees in order. This flat format allows multiple top-level nodes and prevents cycles.

## Render a view

Save the view in `view.voyd`. The `Markdown` import supplies the `<Markdown>` element. It takes a string and produces a subtree without event handlers. To reuse an already parsed document, call `from_static<Msg>(nodes)` with your view's message type.

```voyd
use pkg::markdown::Markdown
use std::vx::all

pub fn view(source: String) -> Html<i32>
  <article><Markdown source={source} /></article>
```

In Node, provide the adapter when invoking the compiled view.

```js
import { createSdk, grant } from "@voyd-lang/sdk";
import markdown from "@voyd-lang/markdown/adapter";
import { renderNodeToString } from "@voyd-lang/vx-dom";

const program = await createSdk().compile({ entryPath: "view.voyd" });
if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
const tree = await program.run({
  entryName: "view",
  args: ["# Hello"],
  grants: [grant.adapter(markdown)],
});
console.log(renderNodeToString(tree));
// <article><h1>Hello</h1></article>
```

Raw HTML becomes text. The adapter permits relative links and HTTP, HTTPS, mail and telephone links. A disallowed link retains its label. Images become links using their alt text, so rendering never fetches image data. VX validates the tree and escapes text and attributes before writing HTML.

Wasmtime runs the component directly. Node loads the prebuilt `renderer.wasm.mjs` declared in the manifest. The browser entry imports those same bindings and uses top-level await to fetch the Wasm asset relative to its module. Neither host runs Jco during startup. The `parseMarkdown` helper and the Voyd operation run synchronously. The renderer rejects inputs over 1,000,000 UTF-16 code units, output over 50,000 nodes and nesting beyond 48 elements. The JavaScript helper reports these limits with a `RangeError`. An application processing untrusted documents should enforce its own size and execution limits.

## Maintain the package

The `@external` declaration in `src/external.voyd` defines the `voyd:markdown/renderer@2` contract. The package ships a prebuilt component and synchronous Jco bindings so ordinary builds need no Rust Wasm target. To change the renderer or the contract, rebuild from the repository root using the pinned Rust compiler and the crate's lockfile.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32-unknown-unknown
npm run generate --workspace @voyd-lang/markdown
RUSTUP_TOOLCHAIN=1.99.1 npm run build:renderer --workspace @voyd-lang/markdown
npm run check:bindings --workspace @voyd-lang/markdown
npm run build --workspace @voyd-lang/markdown
npx vitest run packages/markdown/host tests/integration/src/markdown.test.ts
```

The build script remaps local paths and gives each Wasm crate a stable identifier from its locked package name and version. This keeps host build scripts and procedural macros from changing the output when you build on a different machine.

Commit the generated bindings, `host/portable/renderer.wasm`, `host/portable/renderer.wasm.mjs` and `host/portable/THIRD-PARTY.txt` together with source changes. Append `-- --check` to the renderer build command to compare the resulting bytes without overwriting them.
