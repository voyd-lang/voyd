# Voyd website

The site builds language documentation from `@voyd-lang/reference`, an API
index for the standard library, VX and web and an in-browser editor using the same
Voyd grammar as the VS Code extension.

## Run from a checkout

Use the Node version specified at the repository root, then run these
commands there.

```bash
npm ci
npm -w voyd.dev run dev
```

Open the loopback URL printed by the development server. The reference
watcher follows the getting started guide, language reference and SDK guide.
After changing the standard library, run `npm run bundle:sources` and restart the
development server to refresh the compiler and API index.

## Edit the reference

Edit the [getting started guide](../../packages/reference/docs/README.md),
[language reference](../../packages/reference/docs/language.md) or
[SDK guide](../../packages/reference/docs/sdk.md). The [reference builder](../../packages/reference/scripts/build.mjs)
turns each second-level heading in the language reference into a chapter.
Use a fragment such as `#mutable-parameters` to link within that file. The
builder finds the target chapter and rewrites the link for the site.
From the getting started or SDK guide, link to the same section with
`language.md#mutable-parameters`. Renaming
a chapter changes its URL, so check links from the other guides and open
the published route locally. Keep the [coverage checklist](../../docs/testing/language-coverage.md)
in sync with changes to language behavior.

### Change an example

Edit the [executable sources](../../packages/reference/examples/). The site
renders them directly and the playground imports the complete programs.
The Markdown keeps a generated copy for people reading on GitHub.

1. Put a runnable example or test in a fixture. To show only part of it,
   surround that part with `// #region name` and `// #endregion` at the same
   indentation. Keep setup and assertions outside the region when they
   would distract from the lesson.
2. In the guide, put `<!-- example: first.voyd -->` for a whole file or
   `<!-- example: optional.voyd#fallback -->` for a region immediately above
   a matching `voyd` or `typescript` fence. A new fence can start empty.
3. From the repository root, run `npm -w @voyd-lang/reference run generate:examples`
   and commit the fixture and regenerated Markdown together.
4. Run `npm test -w @voyd-lang/reference`. It checks links and generated
   content, compiles the Voyd fixtures, runs tests and SDK examples, and
   exercises the HTTP example on loopback. Add expected results for new
   entry points in the [example runner](../../packages/reference/scripts/check-examples.mjs).

## Check and build

```bash
npm -w @voyd-lang/reference test
npm -w voyd.dev test
npm -w voyd.dev run typecheck
npx turbo run build --filter=voyd.dev...
npm -w voyd.dev run test:browser
npm -w voyd.dev start
```

The build prerenders the routes to `apps/site/build/client`. Set
`GITHUB_PAGES_BASE_PATH` to the URL prefix when building for a project site.
The development server and build both [generate `/api/`](scripts/build-api.mjs) from public imports of the bundled libraries.
The test suite exercises the compiler worker protocol and bundled examples
through the browser SDK. The opt-in browser check serves the compiled site on
loopback and starts an isolated headless Chrome session. Set `VOYD_BROWSER`
to a Chromium executable to use another installation.

## Playground

Choose an example on `/playground/`. Run the program with Ctrl or Command
and Enter. Add Shift to run Voyd test blocks. Select a diagnostic to move
to the corresponding source location. Each example keeps its changes until
you restore it, leave the playground or reload the page.

A console program exports `main()`. A managed VX app also exports `main()`
and uses the `Ui` effect. [Call `run`](../../packages/reference/docs/language.md#run-an-application)
to connect initialization, updates and the view. The wiki at `/wiki/` shows typed messages
and editable pages.

For a portable preview, export `init()`, `update(model, message)` and
`view(model)` without a `main()` entry. A third `portable::Input` parameter on
`update` receives the event name, text and checked state.

Use a browser with WebAssembly GC and tail calls. Effects yield ordinary
requests to the host. The playground runs the [compiler written in Voyd](../../packages/compiler/IMPLEMENTATION.md)
and the generated Wasm in a dedicated worker. The development server checks
the compiler sources at startup. Production builds use the SDK's packaged
Wasm. The only external grant available to playground programs is local text output.
Each worker request has a 30-second timeout. Each run or test case may write up
to 100,000 UTF-8 bytes. A single response, including combined test output, is
also limited to 100,000 JavaScript string units. The Stop
button terminates the worker. VX renders through the DOM library inside a
shadow root with link and form navigation disabled.

These limits help the tab stay responsive. Large allocations or enormous
views can still exhaust browser resources. No project files or package
adapters load from the user's machine.
