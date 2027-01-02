# Voyd CLI

Use Node 26. Run `voyd --help` to list commands and `voyd <command> --help` for the options accepted by that command. In a checkout use `node apps/cli/bin/vt.js` after `npm ci`.

```sh
voyd check src
voyd inspect src --entry main
voyd run src --grant output
voyd build src --opt --out build/app.wasm
voyd run build/app.wasm --grant output
```

A bare path checks the source. By default Voyd code has no access to host operations, package methods or listeners. A returned value is printed by the CLI. Writing to stdout from inside the program requires a grant.

| Command | Input and behavior |
| --- | --- |
| `check [path]` | Check a source file or directory. The default is `./src`. |
| `expand [path]` | Check source and print [derived implementations](../../packages/reference/docs/language.md#inspecting-and-troubleshooting) with their defining modules. Produces no output for a project without applications. |
| `inspect [path]` | Read possible host requests from source or Voyd Wasm. Add `--entry main` to narrow the report or `--json` for automation. |
| `run [path]` | Invoke a public function in source or Wasm. Defaults to `main`. |
| `serve [path]` | Invoke the same kind of entry with permission to register and serve HTTP routes. |
| `build [path]` | Write portable Wasm to `build/<name>.wasm`, or select `--target native` for an executable. Use `--out -` for Wasm on stdout. |
| `test [path]` | Discover tests under the current directory by default. Use `--list`, `--filter <text>`, `--exact <title>` or `--reporter json`. |
| `doc [path]` | Generate HTML or JSON API documentation. |
| `generate <kind> [path]` | Generate `bindings`, an `adapter` or a browser `registry`. Use `--check` to verify existing output. |
| `build adapter <module>` | Build a portable component and its JS bindings. |
| `bootstrap [directory]` | Start a `console`, `web-ssr`, `vx-ssr`, `vx-spa` or `vx-static` project with `--template`. |

Use `--runtime node` (the default) or `--runtime native` with run, serve, test and inspection. Select the entry and pass a JSON array with `--entry plus --args '[8]'`. Encode i64 values as decimal strings and bytes as base64. Use `--opt` or `-o` for release optimization when compiling source. A Wasm file already has its compilation settings. For counters, use `run --measure` on source or on a module built with `--instrument`. Program writes go to stderr when stdout carries a measurement or JSON test report.

Use `--opt-level voyd` to stop after Voyd optimizations and linking. `--opt-level release` adds the SDK's Binaryen pass and is equivalent to `--opt`. The default is `--opt-level none`.

Diagnostics go to stderr. Voyd highlights source lines in color terminals and uses plain text when redirected. Set `NO_COLOR=1` to disable highlighting or `FORCE_COLOR=1` to keep it through a pipe. The VX starters forward terminal colors during Vite rebuilds and send plain text to the browser overlay.

## Generate an API reference

Run `voyd doc src --namespace my_package --out docs/index.html`. Open
`docs/index.html` locally or publish the directory together. Each module
gets a sibling file such as `index.collections.html`. Use a fresh output
directory for releases so removed modules do not leave old pages behind.

Press `/` to search modules and symbols. Use **On this page** to jump to
a declaration or member. Its heading links directly to that section.
Click an underlined type in a signature to open its public declaration.
To explain a shared type parameter, add a matching level-two heading
such as `//! ## Msg` to the module comment. Uses of the parameter in
that module link to the explanation.
For a single machine-readable file, use `voyd doc src --format json`.

## Explain generated costs

Run `voyd inspect src --costs --opt-level voyd` to see the source sites of snapshots, possible copies, escaping values, closures, collection layouts and resumable calls. Use the same optimization level as the build you are investigating. Add `--json` for machine-readable decisions with UTF-16 offsets.

An emitted operation runs if control reaches the site. A possible copy depends on sharing and a later mutation. An avoided cost shows where the compiler could borrow or use packed storage. The report describes Voyd lowering before Wasm post-link. It does not run the program. See the [examples and counter checks](../benchmarks/results/costs/README.md).

## Select a compiler

Source commands use the self-hosted Voyd compiler. In a checkout, `node apps/cli/bin/vt.js` rebuilds it when needed. `--runtime` selects the host that runs the resulting program.

After `npm run install:global`, use `voyd` for the installed snapshot and `vt` to test local edits. With Git on your PATH, `vt` selects the checkout or linked worktree containing your working directory, even if the source file you pass is elsewhere. Run `npm ci` in each new worktree first. Outside the installing repository, both commands use the snapshot. To switch to a separate clone, rerun the installer there.

VX starters created by a private `install:global` snapshot link to that installation's CLI, SDK and DOM adapter. This keeps the compiler and browser protocol in sync while testing unpublished changes. Reinstalling the snapshot updates the linked packages. Use `--published` for a project that should install registry releases on other machines. The published CLI uses registry dependencies by default.

Use `--compiler build/selfhost/stage3.wasm` to select a trusted compiler with its matching `runtime.wasm` and `runtime-instrumented.wasm` in the same directory. The former `--compiler bootstrap` option has been retired. To test the pinned seed in a checkout, use `--compiler packages/compiler/seed/v1/compiler.wasm`. `doc` also uses the selected compiler for public signatures and comments.

## Build a static site

The `vx-static` starter generates a journal with an index and two posts. Follow the [walkthrough](../../packages/reference/docs/language.md#build-a-static-blog) to build the two modules from scratch. Run the following from a checkout after `npm ci`. With an installed CLI, replace `node apps/cli/bin/vt.js` with `voyd`.

```sh
node apps/cli/bin/vt.js bootstrap journal --template vx-static
npm --prefix journal install
npm --prefix journal test
npm --prefix journal run dev -- --port 4100 --strictPort
```

Open http://127.0.0.1:4100/ and follow a post link. Change the post title in `journal/src/journal.voyd` and save. The dev server runs the Voyd `dev` entry and reloads the current page. Generated development pages live in `.voyd-dev/`. A duplicate route or a failed render leaves the previous pages in place.

To preview the production build, stop the dev server and run these commands.

```sh
npm --prefix journal run build
npm --prefix journal run preview
```

The [entry points](templates/vx-static/src/main.voyd) call `generate_site()` in the [journal](templates/vx-static/src/journal.voyd). The journal registers each filename and complete document with `site.add(file, document)`. Customize the routes and layout there. The [publisher](templates/vx-static/src/lib/site.voyd) ships as project source. Use `site.render()` in tests to inspect the HTML by filename without filesystem access. Production and development builds validate all pages before publishing changes with same-directory renames.

The scripts select `dev`, `build` and `test` [profiles](#named-profiles) in `grants.json`. Each publishing profile can write only its staging file and rename it to a page or the manifest. Tests start with no grants. Production also lists `public/` to check for conflicts. Rendering itself takes no grants. `npm run build` uses `--opt-level voyd` for a one-time run. Use `npm run compile` to keep a release-optimized generator in `app.wasm`.

Vite builds `style.css` and copies `public/` assets without emptying `dist/`. Keep the `.voyd-pages` manifest between builds. It records which pages can be replaced or removed. Other files stay in place. Reserve `.voyd-next` for temporary writes and use one writer per directory. Open `dist/index.html` directly or deploy the HTML, CSS and public assets to a static host. Readers need no JavaScript or Wasm.

To [migrate a previous starter](../../packages/reference/docs/language.md#migrate-an-earlier-static-starter), bootstrap a sibling directory and port your content and shell into `src/journal.voyd`. Build to a fresh directory before switching over. The generator refuses to overwrite HTML files left by `render.mjs` without an ownership record.

## Serve interactive pages

Use `vx-ssr` for pages that need HTML on the first request and interactive navigation afterwards. For an HTTP API or a server that returns its own responses without a VX client, choose `web-ssr`.

```sh
voyd bootstrap pages --template vx-ssr
cd pages
npm install
npm test
npm run dev
```

Open the page source for `/people/ada/posts?sort=oldest` and find the profile and posts. Edit a draft and change the sort order. The parent keeps the draft while the server loads the new order. Follow Home and choose **Get a tip**, **Save tip** and **Recheck tip**. The [page](templates/vx-ssr/src/pages/home.voyd) shows the change immediately and confirms it with a [JSON endpoint](templates/vx-ssr/src/server/api.voyd) independently of navigation. The [walkthrough](../../packages/reference/docs/language.md#serve-interactive-pages) explains how to add another route.

Use `http://localhost:5173` for dev and `http://localhost:4173` for preview. To use another port, pass `-- --port 5174` to either npm script. The starter pins the browser origin and sends the CSRF header on writes. Its API handlers can use [auth](../../packages/auth/API.md), the clock, the `__Host-session` credential cookie and LMDB collections `users`, `sessions` and `limits` under `.data/collections`. Define records and routes in Voyd. The generated README explains how to override the names in `.env.local`.

Use `npm run check` for both entry points. Run `npm run build` to enforce the browser import policy and produce optimized Wasm, then `npm run preview` to exercise that build locally. Only `dist/client/` contains public assets. The server also needs `dist/server.wasm` and a host for page requests and the API. See the [SDK plugin](../../packages/sdk/README.md#serve-vx-pages-with-vite).

## Style and reload VX projects

All three VX starters include Tailwind CSS and its Typography plugin. To try the interactive counter alongside the journal, run these commands from the checkout.

```sh
node apps/cli/bin/vt.js bootstrap counter --template vx-spa
npm --prefix counter install
npm --prefix counter run dev -- --host 127.0.0.1 --port 4101 --strictPort
```

The starter runs [a managed VX application](../../packages/reference/docs/language.md#start-a-browser-project). Edit `src/main.voyd` to change the model, messages and view. The starter applies `@derive(Messages)` to `Msg`. Its [event handler](../../packages/reference/docs/language.md#handle-events) `on_click={() => Msg::reset()}` sends `Msg::Reset {}` to `update`. The browser entry `client.js` mounts the compiled program. Add `services: ["time.sleep"]` to its mount options for [debounced search](../../packages/reference/docs/language.md#debounced-search).

Click **Add one**. Add `h1 { letter-spacing: 0.1em; }` to `counter/style.css` and save. Vite updates the style in place and keeps the count. Now change the heading in `counter/src/main.voyd` to `<h1 class="text-teal-700">Clicks</h1>`. Saving a Voyd file rebuilds Wasm and reloads the page, resetting the count. A compile error appears in the browser until you fix it and save again.

The default address is `127.0.0.1:5173`. Set persistent defaults in the `server` section of `vite.config.js`. The `--strictPort` flag makes a busy port an error. Use `npm run dev` for live edits and `npm run preview` to serve the last production build.

In each project, `style.css` explicitly scans `src/**/*.voyd`. The SPA and SSR starters also scan their HTML entry points. The SSR stylesheet lives in `client/`. Add another `@source` line for components outside `src/`. Write complete utility names so Tailwind can find them. Typography styles nested headings, links and paragraphs through a single wrapper, including content from the [Markdown component](../../packages/markdown/README.md#render-a-view).

```voyd
use pkg::vx::all

pub fn story(title: String, text: String) -> Html
  <article class="prose prose-lg mx-auto px-6">
    <h1>{title}</h1>
    <p>{text}</p>
  </article>
```

## Choosing grants

Start with `voyd inspect app.wasm --entry main`. The report separates startup from request handlers and compares possible calls to the supplied grants. It includes conditional paths that may never run. Inspection reads metadata without instantiating the guest, importing JS providers or building native providers. The host checks actual calls and provider contracts at runtime. Use `--abi` to inspect the Wasm interface, or `--ast`, `--ir` and `--wat` on source to inspect the compiler.

Repeat `--grant` once per selection. For a missing standard operation, text inspection suggests a narrow selector and lists the groups that include it. For a granted file operation, it shows the allowed paths.

| Selector | Access |
| --- | --- |
| `output` | Write text to standard output. |
| `output.bytes` | Unstable. Write raw bytes to stdout. Unavailable in HTTP requests. |
| `stderr` | Write text directly to standard error. |
| `log` | Send structured application logs to standard error. |
| `process.exit` | End this program with a status code. Unavailable in HTTP requests. |
| `input` | Read one line at a time from stdin. Unavailable in HTTP requests. |
| `input.bytes` | Unstable. Read [bounded binary chunks](../../packages/std/README.md#streaming-bytes) from stdin. Unavailable in HTTP requests. |
| `time.sleep`, `time.monotonic_now`, `time.system_now` | One clock operation. The fully qualified operation ID also works. |
| `time.clock` | Read the monotonic and system clocks. |
| `time` | Both clock readings and sleep. |
| `storage.persistent.read`, `storage.persistent.write` | Get keys or set and remove keys in the selected namespace. |
| `storage.temporary.read`, `storage.temporary.write` | The same operations in memory for this application session. |
| `storage.collection.read`, `storage.collection.write` | Read records and scan pages or commit changes in the allowed collections. |
| `auth.password` | Hash, verify or check whether a password hash needs an upgrade. |
| `auth.token` | Generate secure random credentials and derive lookup digests. |
| `auth.codes`, `auth.totp` | Issue and verify keyed codes, or enroll and verify authenticator factors. |
| `auth.passkey`, `auth.oidc` | Provide WebAuthn or request-local OpenID Connect operations. |
| `fs.read_dir:content` | List names and entry kinds in `content`. |
| `fs.read_file:config.json` | Read this file in the working directory. |
| `fs.read_at:input.bin` | Unstable. Read bounded ranges of this file. |
| `fs.read:content` | List `content` and read whole files or ranges of its immediate files. |
| `fs.create_dir:dist` | Create `dist` if absent. Its parent must exist. |
| `fs.write_file:dist/*.html` | Create or overwrite matching files. |
| `fs.append:dist/log` | Unstable. Create this file or append to it without replacing its contents. |
| `fs.remove_file:dist/*.html` | Remove matching regular files. |
| `fs.remove_dir:dist/cache` | Remove this directory if empty. |
| `fs.rename:dist/*` | Move or replace regular files between matching names in the same directory. |
| `fs.write:dist` | Create `dist` and write, append to, rename or remove direct children. Includes empty child directory removal. |
| `fs:dist` | Both `fs.read:dist` and `fs.write:dist`. |
| `external:example:catalog/items@1::count` | One method with an empty capability row. |
| `adapter:example:catalog/items@1` | The interface's methods with empty capability rows. |

A custom operation needs a host implementation. Use the [SDK](https://github.com/voyd-lang/voyd/blob/main/packages/sdk/README.md) and generated bindings to supply it. Granting a method never gives the program independent permission to use that method's capabilities.

### Storage providers

Use `--storage storage.json` on `run`, `test` or `serve` to select one provider. Grant operations separately for startup and HTTP requests. Inspection needs only the grants and never opens the database.

```json
{
  "provider": "lmdb",
  "path": "data/app-node",
  "namespace": "journal",
  "collections": ["posts", "drafts"]
}
```

```sh
voyd run src --storage storage.json --grant storage.persistent
voyd serve src --storage storage.json --request-grant storage.collection.read
voyd inspect src --request-grant storage.collection.scan
```

Each of `storage.persistent`, `storage.temporary` and `storage.collection` grants its read and write groups together. For a single operation append `.get`, `.set` or `.remove` for keys, or `.get`, `.scan`, `.scan_versioned` or `.commit` for collections. The collection list restricts every read and write, including all changes in a batch. Use `[]` to allow only key storage. Key grants apply throughout the namespace.

The LMDB directory is relative to the configuration file unless absolute. Give Node and native application storage separate local directories. The LMDB engines use incompatible formats. Keep database directories outside guest filesystem grants. For an isolated in-memory store use `{"provider":"memory","namespace":"journal","collections":["posts"]}`. Omit `path` for memory.

Both providers keep temporary keys in memory. Each run and each test gets a fresh temporary store. A listener shares one store across startup and all its requests. Use request authentication for user sessions. Never put session credentials in application storage.

For an installed adapter, set `"provider": "package:@example/store"` in a **trusted** storage file. Package lookup starts beside that file. Only a selected storage grant opens the provider. Declare supported targets in the package manifest, for example

```json
{
  "name": "@example/store",
  "exports": { "./storage": "./dist/storage.js" },
  "voyd": { "storage": { "abi": 1, "node": "./storage", "native": "./host/Cargo.toml" } }
}
```

The Node export is a default [SDK storage factory](../../packages/sdk/README.md#storage-and-authentication). It receives the namespace, collection names and optional resolved path. A native crate uses the same [voyd-storage crate](../../native/crates/storage/src/lib.rs) as the runner and exports `pub fn storage(path: Option<&std::path::Path>) -> anyhow::Result<Box<dyn voyd_storage::Database>>`. The host partitions keys, creates revisions and runs the backend's snapshot reads and atomic commits on blocking workers. [The cross-host fixture](../../scripts/native/storage.mjs) shows a working implementation. Use `--include-storage @example/store` to link the package at native image build time. Select the same package and grant operations separately at run time. Both JavaScript and Rust providers, including build scripts, execute with host privileges. Review them before selecting them. Unsupported targets fail without falling back to another database.

### Authentication adapters

Install `@voyd-lang/auth` in the application. For hashing and verification alone, `voyd run src --grant auth.password` needs no listener, private configuration or database. Narrow this to `auth.password.verify` for a verifier. The CLI enables optional native adapters when selected. A native image still needs explicit grants when launched.

On a server use `--request-grant` for each required operation or group. OIDC requires a direct request grant. For TOTP, short codes, passkeys or OIDC, pass `--auth-adapters /private/adapters.json` with only the needed keys, relying parties or provider endpoints. This file never grants operations. Use `--web web.json` for the public origin and exact cookie names. Select persistence separately with `--storage storage.json`. See [a complete server example](../../docs/architecture/storage-and-auth.md#grant-the-server-access) and the [adapter configuration](../../packages/auth/API.md#host-access).

### Streams, logging and exit status

Run the [diagnostics example](../../examples/diagnostics.voyd) from a checkout.

```sh
node apps/cli/bin/vt.js run examples/diagnostics.voyd --grant output --grant log --log-level debug
node apps/cli/bin/vt.js run examples/diagnostics.voyd --entry invalid --grant stderr --grant log --grant process.exit
```

The first call prints `Ready` on stdout and two log records on stderr. The second writes diagnostics only to stderr and exits with status 2. Add `--runtime native` to run either command with Wasmtime.

`--log-level` selects the minimum severity in ascending order of `debug`, `info` (default), `warn` and `error`. It works with inline grants or a grants file. Filtering applies only to logs. Each retained record is one write like `[warn] Using defaults` followed by a line feed. Granting `log` gives no direct stream access.

`process::exit(code)` requests cooperative shutdown. The CLI waits for cleanup, prints no return value or panic for the exit, and uses the low eight bits as the process status. Use 0–255 for portable statuses. An ordinary integer returned by `main` is still printed with a successful status. In a test, even `exit(0)` fails the case because the test body did not finish.

### Scoped file access

The [static files example](../../examples/static-files/main.voyd) turns `content/index.md` and `content/about.md` into two HTML files. From the repository root, run

```sh
cd examples/static-files
node ../../apps/cli/bin/vt.js run main.voyd \
  --grant fs.read_dir:content --grant 'fs.read_file:content/*.md' \
  --grant fs.create_dir:dist --grant 'fs.write_file:dist/*.html'
```

Expect `{"$variant":"Ok","value":2}` and open `dist/index.html` and `dist/about.html`. The placeholder renderer counts the UTF-8 bytes of each Markdown file, including frontmatter. Rerunning overwrites matching pages and leaves other files alone. Add `--runtime native` on Unix to run with Wasmtime.

The example uses `entry.read_string()` to read `entry.path()` and `entry.stem()` to name each page. See [directory entries](../../packages/reference/docs/language.md#directory-entries) for the complete API.

The part after `:` restricts where the operation can run. Paths start in the process working directory, even when the policy lives elsewhere. The host matches the requested path at call time. A pattern can cover files created later. Quote patterns in shell commands so the shell leaves them intact.

| Selector | Matches | Outside its scope |
| --- | --- | --- |
| `fs.read_file:articles/*.md` | `articles/a.md`, `articles/.draft.md` | `articles/2026/a.md`, listing `articles` |
| `fs.read_file:articles/**/p?.md` | `articles/p1.md`, `articles/2026/pé.md` | `articles/p10.md` |
| `fs.read:articles/**` | Listings and regular files at every depth in `articles` | Files in `articles-old` |
| `fs:dist/**` | Create, list and manage the output tree | Removing `dist` itself |

Individual selectors match the operation’s path. `*` consumes zero or more characters within one component, `?` consumes one Unicode scalar and `**` occupies a complete component and matches zero or more directory levels. Matching is case-sensitive and includes dotfiles. A final `/**` on a file operation or directory removal selects descendants. Groups accept a literal directory with an optional `/**`. `fs.write:dist/**` allows creating directories one level at a time. Directory removal always requires an empty target.

Repeat an operation for multiple paths. A repeated operation and identical pattern after group expansion is an error. The published ID `voyd.std.fs.read` means the individual `fs.read_file` operation. Likewise `voyd.std.fs.write` means `fs.write_file`. Use the short `fs.read` and `fs.write` for the groups.

Use slash-separated components like `site/content`. Omit the trailing slash in grants. Directory calls accept either `content` or `content/`. Absolute paths, empty components, `.`, `..`, backslashes, colons and NUL are rejected. These grants cannot be delegated to an adapter or used as HTTP request grants.

A missing grant stops the program at the operation. With a grant, the call returns a Voyd `Result`. An out-of-scope path, a symlink in the path or a file with multiple hard links returns `EACCES`. Other errors include `ENOENT` for missing paths, `ENOTDIR` for a non-directory and `UTF8` for invalid text or entry names. Inspection checks the operation grant. The path is checked when the call runs.

File changes are independently grantable. `fs::rename("dist/index.tmp", to: "dist/index.html")` can use `--grant fs.rename:dist/index.tmp --grant fs.rename:dist/index.html`. This permits replacement, so grant it only when overwriting is acceptable. Both names must be in scope, even if the destination does not exist. A successful same-directory rename publishes one file in a single OS operation. Moving directories, copying between roots and following links are unsupported. `fs::remove_dir("dist/empty")` accepts an optional trailing slash and returns `ENOTEMPTY` when children remain. It never recurses. Missing entries return `ENOENT`.

The native Unix host opens each component relative to an open parent and uses `renameat` and `unlinkat`. Node starts one helper process on the first file operation of a run. It checks each directory's device and inode after changing its own working directory, then works on individual entry names. The CLI's working directory stays fixed. Both implementations reject links, multiply linked files and special files when checking file operands. Operations on directory entries never follow a substituted leaf symlink to its target. Use an output directory with a single writer. Checking an entry's kind and changing its name are separate system calls. A concurrent writer can replace an entry before the change, and publishing several files is not transactional.

## Grants files

Use `--grants policy.json` for a reusable policy, a provider pin or an effectful method. Files are read only when explicitly selected. Keep grants and limits together in the file. The CLI rejects combinations with inline grants or limits, unknown fields and duplicate keys.

### Named profiles

For several entry points, give each a complete policy in `grants.json`.

```json
{
  "profiles": {
    "test": { "grants": [] },
    "dev": { "grants": ["fs.read_dir:articles", "fs.read_file:articles/*.md", "fs:.voyd-dev"] },
    "build": {
      "grants": ["fs.read:articles", "fs.read_dir:public", "fs:dist"],
      "limits": { "maxTasks": 20 }
    }
  }
}
```

```sh
voyd inspect src --entry dev --grants grants.json#dev
voyd run src --entry dev --grants grants.json#dev
voyd test src --grants grants.json#test
voyd run src --grants grants.json#build
```

The file contains either one policy or a single `profiles` object. Select exactly one profile by name. Names use ASCII letters, digits, underscores and hyphens. No default profile is chosen, no permissions are inherited, and an unknown name fails before execution. Each profile can include its own `limits` and HTTP `request` policy. To use one policy without profiles, omit the `#name` suffix.

### Policy format

Node and standalone native programs use the same file format. Write limits as unsigned decimal integers without fractions or exponents. Task and output budgets range from 0 to 9007199254740991. A deadline ranges from 1 to 2147483647 milliseconds and applies only to a single invocation. An omitted `functions` list allows all methods covered by your approvals. An empty list or `null` is an error.

```json
{
  "grants": [
    "output",
    {
      "kind": "external",
      "provider": "@example/postgres",
      "external": "example:postgres/db@1::lookup",
      "capabilities": ["example.db.read"]
    }
  ],
  "limits": { "timeoutMs": 5000, "maxTasks": 32, "maxOutputBytes": 65536 }
}
```

```sh
voyd inspect app.wasm --entry main --grants policy.json
voyd run app.wasm --grants policy.json
```

Here only `lookup` receives approval for the read capability. For several methods of one interface use `"kind": "adapter"`, `"adapter": "example:postgres/db@1"` and `"functions": ["lookup", "count"]`. Every named method must have its full capability row approved. Omitting `functions` selects methods whose rows are covered. A provider pin checks the installed package name. Pin and review the package version separately.

A portable component can call declared host operations through its own nested `grants`. Give the method only the operations it needs. Its siblings and caller get none of them. For example, this server lets a single request method sleep.

```json
{
  "request": {
    "grants": [
      {
        "kind": "external",
        "external": "example:text/format@1::delayed",
        "grants": ["time.sleep"]
      }
    ],
    "limits": { "maxTasks": 8, "maxOutputBytes": 4096 }
  }
}
```

## HTTP and execution limits

```sh
voyd serve server.voyd --port 8080 --request-grant time.sleep
voyd serve build/server.wasm --runtime native --grants server.json
```

The listener defaults to loopback and the application's port. Use `--port 0` for a free port. The body limit defaults to 1 MiB. Use `--max-body-bytes` to change it. Publishing `/openapi.json` requires `--openapi`. Use `--client <path>` to serve an explicit browser module. In a standalone native executable or the native file runner, use `--serve` to enable the listener.

Startup uses `--grant`. Requests use `--request-grant` and begin with fresh limits. Neither scope inherits authority from the other. Unhandled requests return a generic 500 and the host reports the cause locally.

- `--max-tasks` counts child and detached tasks created over a run. `--max-output-bytes` counts binary output plus UTF-8 bytes in stdout, stderr and log messages before filtering. Host-added log labels and line feeds are excluded. Each test has its own budget.
- Use `--request-max-tasks` and `--request-max-output-bytes` for individual requests.
- `--timeout-ms` sets a deadline per run or test, including synchronous guest loops. Node uses a worker. The native runner terminates the invocation process. HTTP listeners and callbacks do not support deadlines.

### Cookies, headers and authentication

`serve --web web.json` grants specific HTTP request capabilities. Every field is optional and starts empty or disabled.

```json
{"cookies":["theme"],"headers":["X-Request-ID"],"redirects":true}
```

This lets handlers read, set and remove the `theme` cookie, write the named response header and redirect to a local path. `Set-Cookie`, `Location` and transport headers have separate protections.

For [credential grants](../../packages/web/README.md#credential-permissions) add `"authorization": true` for the Authorization header or set `"origin": "https://journal.example"` and `"credentialCookies": ["__Host-journal"]` for a protected session cookie. Neither option creates routes, chooses a database or supplies account logic. See [the auth package](../../packages/auth/README.md) for application-level session handling. The former `--auth` service configuration is incompatible.

## Trust boundary

Grants control the guest's host calls. Choose trusted compiler inputs, Wasm artifacts, packages and host implementations. An empty capability row describes the contract. Platform providers and prebuilt JavaScript bindings execute with host privileges. Native builds can run Cargo build scripts. `build --target native --include-adapter <id>` links a provider and leaves its runtime permissions empty. A linked factory is initialized only when a grant selects its interface. Use process or OS isolation for untrusted host code and for hard memory limits.
