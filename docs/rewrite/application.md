# Reading Room

Preview the number of copies left after borrowing one book. Each request starts with the branch's original catalogue. Previewing a loan never places a reservation.

From the repository root, use Node 26 and install dependencies with `npm ci`. Start the app with the SDK launcher.

```sh
npm run example
```

Open [Reading Room](http://127.0.0.1:3000/). Click **Paris** to change the title and copy counts. Click **London** to return to the original branch. The selected button is disabled. Stop the server with Ctrl+C.

## Try the API

| Request | Expected response |
| --- | --- |
| [London book 2](http://127.0.0.1:3000/api/books/2) | The Orchard, 1 available and 0 after the loan |
| [Paris book 2](http://127.0.0.1:3000/api/books/2?paris=true) | Le Verger, 3 available and 2 after the loan |
| [Missing book](http://127.0.0.1:3000/api/books/99) | 404 with the message `Unknown book 99` |
| [Invalid query](http://127.0.0.1:3000/api/books/2?paris=maybe) | 400 before the request callback |
| [OpenAPI](http://127.0.0.1:3000/openapi.json) | The integer path argument, optional Boolean query and typed selection request |

[library.voyd](../../examples/reading-room/src/library.voyd) provides two implementations of `Library`. Its `preview` function keeps a snapshot, writes to the dictionary and reads both values. A missing book returns a recoverable error.

[main.voyd](../../examples/reading-room/src/main.voyd) registers the routes and produces the typed HTML view. The [browser module](../../examples/reading-room/client.ts) attaches handlers to the HTML already in the page. Each click sends a `Selection` to `POST /api/view`. The server decodes it, calls the same Voyd view and returns the updated tree. The [launcher](../../examples/reading-room/server.ts) bundles this module in memory and passes it explicitly to the SDK. For the HTTP API and server-rendered HTML alone, run `node apps/cli/bin/vt.js serve examples/reading-room --port 3001`.

## Reproduce the checks

```sh
node apps/cli/bin/vt.js test examples/reading-room --exact "previewing the last copy keeps the original shelf"
npx vitest run tests/integration/src/application.test.ts
```

The integration check starts an optimized server on a free loopback port. It requests the JSON, HTML, browser bundle and OpenAPI document, then hydrates the returned markup in Happy DOM. A click must reach one server callback and update the existing controls.

For the real browser check, install Chrome locally. The script starts headless Chrome with an isolated profile. It uses the default Chrome installation unless `VOYD_BROWSER` names a specific Chrome or Chromium executable.

```sh
node --conditions=voyd-source --import tsx examples/reading-room/check-browser.mjs
```

Both debug and release run at desktop and mobile sizes. Each browser loads the application from its loopback URL and selects Paris and then London. The check verifies the exact JSON messages, the disabled controls, the displayed copy counts and one server callback per selection.

To repeat this browser check against the built SDK and browser packages, use the production package exports.

```sh
npm run build
NODE_ENV=production node --import tsx examples/reading-room/check-browser.mjs
```
