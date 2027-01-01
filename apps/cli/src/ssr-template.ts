import { readFileSync } from "node:fs";

export const ssrTemplate = {
  get files(): Record<string, string> {
    return Object.fromEntries(
      [
        "vite.config.js",
        "client/index.html",
        "client/main.js",
        "client/style.css",
        "src/browser.voyd",
        "src/server.voyd",
        "src/server/api.voyd",
        "src/routes.voyd",
        "src/site.voyd",
        "src/pages/home.voyd",
        "src/pages/home/server/load.voyd",
        "src/pages/posts.voyd",
        "src/pages/posts/server/load.voyd",
        "src/pages/profile.voyd",
        "src/pages/profile/server/load.voyd",
      ].map((file) => [
        file,
        readFileSync(
          new URL("../templates/vx-ssr/" + file, import.meta.url),
          "utf8",
        ),
      ]),
    );
  },
  scripts: (cli: string) => ({
    test: cli + " test src/server.voyd --fail-empty-tests",
    check: cli + " check src/server.voyd && " + cli + " check src/browser.voyd",
    dev: "vite",
    build: "vite build",
    preview: "vite preview",
  }),
  instructions: `
Open http://localhost:5173/ and /people/ada/posts?sort=oldest. View source to see the HTML, then inspect the Network
tab as you navigate. The first render uses the embedded public seed. A click
loads a new seed and Back restores the matching route. A full reload also
works with JavaScript disabled.

- Start with src/pages/home.voyd and its adjacent server/load.voyd.
- Declare paths in src/routes.voyd. @derive(Routes) supplies the parser
  for ssr::pages<Route, PageData>(). In src/site.voyd, add each public Data
  type to PageData and register its page. Pair the page with a loader in
  src/server.voyd.
- Choose Get a tip, Save tip and Recheck tip. The page updates immediately
  and confirms the change with POST /api/tips/1. The demo record in
  src/server/api.voyd is shared and resets on restart. Its POST handler
  checks the origin and CSRF header. Authorize user actions separately.
- Type a profile draft. Open Posts, change the sort order and refresh.
  Your draft follows the parent. Going Home clears it.
- Keep private modules under server/. Keep secrets out of the public seed.
  Use npm run build to check the browser import boundary. The dev server
  rebuilds on Voyd changes. Tailwind scans src/**/*.voyd and client/index.html.
  Typography is enabled for prose classes.

## Accounts and storage

Write routes under src/server/ and register them in src/server.voyd.
Use pkg::auth for passwords, tokens and sessions, and std::storage for
your own records. Only API handlers get these grants and a clock.
The browser sends the CSRF header on ssr::post. Call
RequestProtection::check_write() before mutations, including login.

Dev and preview share local LMDB data in .data/collections. The API can
access users, sessions and limits and use the __Host-session credential
cookie. To change these names, override either setting in .env.local and
restart Vite. The collection list replaces the defaults.

    VOYD_COLLECTIONS=users,sessions,limits,profiles
    VOYD_SESSION_COOKIE=__Host-myapp

## Preview

Run npm run build and npm run preview for a local release preview. Keep
dist/server.wasm private. Serving dist/client by itself omits page rendering
and the API. The Vite development and preview servers are for local use.
`,
};
