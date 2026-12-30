# Option D with colocated loaders

One managed Voyd app renders a feed, a profile and a nested media tab. Run
from the repository root after the normal build.

```sh
node --conditions=voyd-source --import tsx examples/vx-ssr/host.ts /people/ada/media
npx vitest run tests/integration/src/vx-managed.test.ts -t social
node --conditions=voyd-source --import tsx examples/vx-ssr/probes.ts
npx vitest run packages/sdk/src/__tests__/sdk.test.ts -t 'source policy'
node apps/cli/bin/vt.js expand examples/vx-ssr/src/browser.voyd
```

The [social integration cases](../../tests/integration/src/vx-managed.test.ts)
take about 6–8 seconds here for four builds and two happy-dom mounts. After
changing the public seed, regenerate the transport with
`node apps/cli/bin/vt.js generate bindings examples/vx-ssr/src/browser.voyd --out examples/vx-ssr/transport.generated.ts`.

## What crosses the boundary

[Routes](src/routes.voyd) uses a [library template](src/routing.voyd) to
derive `Route::parse(path)` and `route.url()`. The subset supports literal
paths and one lowercase ASCII handle on variants marked `@named()`.

```voyd
@route("/people/:user/media")
@named()
Media { user: String }
```

[The server](src/server.voyd) matches the typed route and calls the adjacent
[loader](src/pages/profile/server/load.voyd) under a scoped directory fixture.

```voyd
let parent = Route::Profile { user }
Seed::Profile {
  person: load(profile::page(), parent, people::fetch),
  tab: load(media::page(), route, photos::fetch)
}
```

Only public `Data` values travel in `Seed`. The server snapshots the shared
view. [The browser](src/browser.voyd) restores that seed directly. Refresh
and link clicks request a new seed through a generated transport binding.
[The local host](host.ts) supplies fixture revision 1 for SSR and 2 for later
requests. Its [SDK policy](../../packages/sdk/README.md#restrict-project-sources)
rejects server files, including re-exports. The integration test checks
the loader's unique directory prefix in server Wasm and its absence from
browser Wasm and seed in both default and release builds.

## What type-checks

- [Page](src/page.voyd) ties a route variant and data to private model and
  message types. The loader is a separate argument. [Probes](probes.ts)
  reject a media parameter or feed result on the profile page. An open
  loader callback forwards `Directory` and an empty caller row rejects it.
- `R: Route` asks for a trait implementation. Each page supplies
  `route: (r) => r` to widen its variant to the union at a concrete site.
- A mixed page array infers a union. Calling one `init` on that union fails.
  [Composition](src/social.voyd) packages each child first, yielding a
  homogeneous `Array<Active<Seed>>`.

```voyd
children.push(next.activate(profile::page(), Route::Profile { user }, profile_data))
```

Each activation owns a typed `Ref<M>`. A single `Deliver` variant carries
the transition. Only update writes the cell. Views receive frozen values.
`map_view` and `scoped` use the same URL. Matching routes retain their state
across new data. Closing media cancels its preview while the profile stays
active. Reopening creates a fresh draft.

An earlier `snapshot: fn(): () -> Active<S>` field stalled checking the full
app. Small recursive examples still checked. The working version returns
only a view from the stored callback and rebuilds the snapshot in a method.

**Effect limit (V-542).** An inferred update passed through an open callback
can lose a stored callback's `Sleep` requirement. The probe shows empty
inspection and a runtime request. Child updates and delivery explicitly
allow VX scheduling and sleep. The root also names transport and navigation.
Keep those bounds until effect inference is fixed.

The shell still enumerates public seed shapes and manually pairs routes
with projections. A wrong projection can panic. Next, derive those pairs
together and validate pattern uniqueness. This harness handles link pushes
and refresh only. It omits history traversal, network failures and login.
