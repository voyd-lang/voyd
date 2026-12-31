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
Visit / and /people/ada/posts?sort=oldest. View source to see the HTML, then inspect the Network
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
  src/server/api.voyd is shared and resets on restart. For real writes,
  implement authorization and CSRF protection on the server.
- Type a profile draft. Open Posts, change the sort order and refresh.
  Your draft follows the parent. Going Home clears it.
- Keep private modules under server/. Keep secrets out of the public seed.
  Use npm run build to check the browser import boundary. The dev server
  rebuilds on Voyd changes. Tailwind scans src/**/*.voyd and client/index.html.
  Typography is enabled for prose classes.

Run npm run build and npm run preview for a local release preview. Keep
dist/server.wasm private. Serving dist/client by itself omits page rendering
and the API. The Vite development and preview servers are for local use.
`,
};
