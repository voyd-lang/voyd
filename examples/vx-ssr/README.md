# Nested VX pages

For a new project start with [the SSR starter](../../apps/cli/README.md#serve-interactive-pages). This example uses the same [page library](../../packages/std/src/vx/ssr.voyd) with a fixture transport so tests can control the clock and the data returned on refresh.

Run these commands from the repository root after building.

```sh
node --conditions=voyd-source --import tsx examples/vx-ssr/host.ts /people/ada/media
npx vitest run tests/integration/src/vx-managed.test.ts -t social
node --conditions=voyd-source --import tsx examples/vx-ssr/probes.ts
```

## Follow one request

1. The [route union](src/routes.voyd) derives its parser and URL builder from [`std::vx::routing`](../../packages/std/src/vx/routing.voyd). The media path captures Ada's handle.
2. The [site](src/social.voyd) defines a flat union of public records and registers Media under Profile. The same tree drives both programs.
3. [The server](src/server.voyd) pairs each page with a loader. It supplies a fixture directory to the [profile loader](src/pages/profile/server/load.voyd). The resolved document contains a profile followed by a media record.
4. The profile view inserts its outlet under the tabs. The gallery layout wraps the media view. The server snapshots this tree and [the browser](src/browser.voyd) hydrates from the same document.
5. The [host](host.ts) uses revision 1 for the initial document and revision 2 for later requests. Refreshing updates the bio and preserves both models. Closing the tab keeps the profile's follow state and cancels the tab's pending work. Leaving the profile removes its state too.

## Check isolation

The [integration tests](../../tests/integration/src/vx-managed.test.ts) check default and optimized builds. They reject indirect loader imports, look for a private directory prefix in the server module and verify it stays out of the browser module and public seed. The [type probes](probes.ts) also show how a wrong loader result, wrong route or missing effect fails.

After changing the public seed regenerate this example's fixture binding with `node apps/cli/bin/vt.js generate bindings examples/vx-ssr/src/browser.voyd --out examples/vx-ssr/transport.generated.ts`. The [Vite plugin](../../packages/sdk/README.md#serve-vx-pages-with-vite) handles that step automatically in a generated project.
