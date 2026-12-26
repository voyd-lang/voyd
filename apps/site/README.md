# Voyd website

The site builds language documentation from `@voyd-lang/reference`, an API
index from the standard library and an in-browser editor using the same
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

Run `npm test -w @voyd-lang/reference` to validate chapter links. Renaming
a chapter changes its URL, so check links from the other guides and open
the published route locally. Keep the [coverage checklist](../../docs/testing/language-coverage.md)
in sync with changes to language behavior.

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
The development server and build both generate `/std/` with the Voyd CLI.
The test suite exercises the compiler worker protocol and bundled examples
through the browser SDK. The opt-in browser check serves the compiled site on
loopback and starts an isolated headless Chrome session. Set `VOYD_BROWSER`
to a Chromium executable to use another installation.

## Playground

Choose an example on `/playground`. Run the program with Ctrl or Command
and Enter. Add Shift to run native test blocks. Select a diagnostic to move
to the corresponding source location. Each example keeps its changes until
you restore it, leave the playground or reload the page.

A console program exports `main()`. A VX application exports `init()`,
`update(model, message)` and `view(model)`. Add a third `VxInput` parameter
to `update` for text and checkbox events. The wiki at `/wiki` shows typed
messages and editable pages.

Use a browser with WebAssembly GC and tail calls. Effects yield ordinary
requests to the host. The playground runs the [compiler written in Voyd](../../packages/compiler/selfhost/README.md)
and the generated Wasm in a dedicated worker. The development server checks
the compiler sources at startup. Production builds use the SDK's packaged
Wasm. The only grant available to playground programs is local text output. Each operation
has a 30-second timeout and a 100,000-character output limit. The Stop
button terminates the worker. VX renders through the DOM library inside a
shadow root with link and form navigation disabled.

These limits help the tab stay responsive. Large allocations or enormous
views can still exhaust browser resources. No project files or package
adapters load from the user's machine.
