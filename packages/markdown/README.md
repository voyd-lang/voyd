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
use pkg::vx::static::all
use pkg::vx::{ portable, tree }

pub fn view(source: String) -> tree::Html<void>
  portable::snapshot(<article><Markdown source={source} /></article>)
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

## Parse typed YAML frontmatter

`parse_frontmatter<T>(source)` accepts a `String` or `StringSlice` and returns `Result<Frontmatter<T>, FrontmatterFailure>`. On success, `metadata` has type `T` and `body` starts immediately after the closing delimiter line. Pass just the body to the view. Calling `<Markdown>` or `to_static` directly still treats the whole input as Markdown.

```voyd
use pkg::markdown::{ FrontmatterFailure, Markdown, parse_frontmatter }
use pkg::vx::static::all
use pkg::vx::{ portable, tree }

pub obj PostMetadata { title: String, date: String, tags: Array<String> }

pub fn main(source: String) -> Result<tree::Html<void>, FrontmatterFailure>
  let post = parse_frontmatter<PostMetadata>(source)?
  let page: Html = <article>
    <h1>{post.metadata.title}</h1>
    <Markdown source={post.body} />
  </article>
  Ok { value: portable::snapshot(page) }
```

The [flog example](../../examples/flog-frontmatter/main.voyd) also displays the date and tags. Run it from the repository root with Node 26 and `jq`. The CLI takes a JSON array of arguments, so `jq` wraps each complete file as one string. Voyd handles the parsing and returns a VX tree for each page.

```sh
for file in examples/flog-frontmatter/content/*.md; do
  node apps/cli/bin/vt.js run examples/flog-frontmatter/main.voyd \
    --args "$(jq -Rs '[.]' "$file")" \
    --grant adapter:voyd:markdown/frontmatter@1 \
    --grant adapter:voyd:markdown/renderer@2
done
```

For parsing alone grant only `external:voyd:markdown/frontmatter@1::split_frontmatter`. The low-level operation transports the mapping as JSON within the package. The public generic function validates it using [Voyd's typed data decoder](../../docs/architecture/data-interop.md). The same portable component supplies both operations. For a native executable include each interface with its own `--include-adapter` flag.

### Format and errors

- Start on line one with exactly `---`. The next line consisting of exactly `---` closes the header. LF and CRLF work, and the closing line may end at EOF. No BOM, indentation or trailing spaces are accepted on the delimiter lines. Remaining blank lines, line endings and later thematic breaks are preserved.
- Supply one YAML mapping with unique scalar keys interpreted as field names. Use `{}` for an empty mapping. Block and flow collections, comments, single and double quotes, literal blocks (`|`) and folded blocks (`>`) work. Quoted values and dates like `2026-12-27` stay strings. Plain values resolve to strings, true/false, null, signed 64-bit decimal integers or finite decimal floating-point numbers. Anchors, aliases and explicit tags are rejected before expansion. There is no merge-key processing.
- Use a public object or record schema, including nested records and arrays. Missing optional fields become `None`. Explicit null is a supplied value. Extra fields fail at every depth unless you pass `options: DecodeOptions { unknown_fields: IgnoreUnknownFields {} }` with both types imported from `std::data`.
- A `std::data::DecodeError` gives a category such as `MissingField`, `UnknownField` or `TypeMismatch`, a path such as `$.tags[1]`, and the expected and actual types. A `FrontmatterError` gives a message, a one-based line and column, and a code. `missing` means no exact opener, `unclosed` means no closing fence, `yaml` means invalid or unsupported YAML, and `encoding` means invalid adapter data.
- `limit` rejects a document over 1,000,000 UTF-16 code units, a header over 65,536 UTF-8 bytes between the fences (including line endings), or more than 32 open collections including the root. Limit and delimiter errors can point to the start of the affected region. Bound file reads separately for untrusted input.

## Maintain the package

The `@external` declarations in `src/external.voyd` define the renderer and frontmatter contracts. The package ships a prebuilt component and synchronous Jco bindings so ordinary builds need no Rust Wasm target. To change the renderer or the contract, rebuild from the repository root using the pinned Rust compiler and the crate's lockfile.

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
