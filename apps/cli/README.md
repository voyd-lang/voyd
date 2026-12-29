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
| `bootstrap [directory]` | Start a `console`, `web-ssr`, `vx-spa` or `vx-static` project with `--template`. |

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

Use `--compiler build/selfhost/stage3.wasm` to select a trusted compiler with its matching `runtime.wasm` and `runtime-instrumented.wasm` in the same directory. The former `--compiler bootstrap` option has been retired. To test the pinned seed in a checkout, use `--compiler packages/compiler/seed/v1/compiler.wasm`. `doc` also uses the selected compiler for public signatures and comments.

## Build a static site

The `vx-static` starter generates a journal with an index and two posts. Run the following from a checkout after `npm ci`. With an installed CLI, replace `node apps/cli/bin/vt.js` with `voyd`.

```sh
node apps/cli/bin/vt.js bootstrap journal --template vx-static
npm --prefix journal install
npm --prefix journal test
npm --prefix journal run dev -- --port 4100 --strictPort
```

Open http://127.0.0.1:4100/ and follow a post link. Change the post title in `journal/src/main.voyd` and save. The dev server recompiles the program, runs `pages()` and reloads the current page. Generated development pages live in `.voyd-dev/`.

To preview the production build, stop the dev server and run these commands.

```sh
npm --prefix journal run build
npm --prefix journal run preview
```

The build compiles the program to Wasm, calls `pages()` once and renders each VX tree into the `index.html` shell. Vite builds `style.css` and copies assets from `public/` if present. Each build replaces `dist/`, so keep source files outside it. Open `dist/index.html` directly or publish the contents of `dist/` on a static host. Readers need no JavaScript or Wasm.

## Style and reload VX projects

Both `vx-static` and `vx-spa` include Tailwind CSS and its Typography plugin. To try the interactive counter alongside the journal, run these commands from the checkout.

```sh
node apps/cli/bin/vt.js bootstrap counter --template vx-spa
npm --prefix counter install
npm --prefix counter run dev -- --host 127.0.0.1 --port 4101 --strictPort
```

Click **Add one**. Add `h1 { letter-spacing: 0.1em; }` to `counter/style.css` and save. Vite updates the style in place and keeps the count. Now change the heading in `counter/src/main.voyd` to `<h1 class="text-teal-700">Clicks</h1>`. Saving a Voyd file rebuilds Wasm and reloads the page, resetting the count. A compile error appears in the browser until you fix it and save again.

The default address is `127.0.0.1:5173`. Set persistent defaults in the `server` section of `vite.config.js`. The `--strictPort` flag makes a busy port an error. Use `npm run dev` for live edits and `npm run preview` to serve the last production build.

In each project, `style.css` explicitly scans `src/**/*.voyd` and `index.html`. Add another `@source` line for components outside `src/`. Write complete utility names so Tailwind can find them. Typography styles nested headings, links and paragraphs through a single wrapper, including content from the [Markdown component](../../packages/markdown/README.md#render-a-view).

```voyd
use std::vx::all

pub fn story(title: String, text: String) -> Html<i32>
  <article class="prose prose-lg mx-auto px-6">
    <h1>{title}</h1>
    <p>{text}</p>
  </article>
```

## Choosing grants

Start with `voyd inspect app.wasm --entry main`. The report separates startup from request handlers and compares possible calls to the supplied grants. It includes conditional paths that may never run. Inspection reads metadata without instantiating the guest, importing JS providers or building native providers. The host checks actual calls and provider contracts at runtime. Use `--abi` to inspect the Wasm interface, or `--ast`, `--ir` and `--wat` on source to inspect the compiler.

Repeat `--grant` once per selection. Each selector corresponds to an SDK grant.

| Selector | Access |
| --- | --- |
| `output` | Write to standard output. |
| `stderr` | Write text directly to standard error. |
| `log` | Send structured application logs to standard error. |
| `exit` | End this program with a status code. Unavailable in HTTP requests. |
| `vx` | Render a VX tree as a validated static HTML fragment with `std::vx::render_static`. |
| `input` | Read one line at a time from stdin. Unavailable in HTTP requests. |
| `time.sleep`, `time.monotonic_now`, `time.system_now` | One clock operation. The fully qualified operation ID also works. |
| `time` | All three operations in the host clock descriptor. |
| `fs.read_dir:content` | List the names and kinds of immediate children of `content`. |
| `fs.read:content` | Read regular files directly inside `content`. |
| `fs.create_dir:dist` | Create `dist` if absent. Its parent must exist. |
| `fs.write:dist` | Create or overwrite regular files directly inside `dist`. |
| `external:example:catalog/items@1::count` | One method with an empty capability row. |
| `adapter:example:catalog/items@1` | The interface's methods with empty capability rows. |

A custom operation needs a host implementation. Use the [SDK](https://github.com/voyd-lang/voyd/blob/main/packages/sdk/README.md) and generated bindings to supply it. Granting a method never gives the program independent permission to use that method's capabilities.

### Streams, logging and exit status

Run the [diagnostics example](../../examples/diagnostics.voyd) from a checkout.

```sh
node apps/cli/bin/vt.js run examples/diagnostics.voyd --grant output --grant log --log-level debug
node apps/cli/bin/vt.js run examples/diagnostics.voyd --entry invalid --grant stderr --grant log --grant exit
```

The first call prints `Ready` on stdout and two log records on stderr. The second writes diagnostics only to stderr and exits with status 2. Add `--runtime native` to run either command with Wasmtime.

`--log-level` selects the minimum severity in ascending order of `debug`, `info` (default), `warn` and `error`. It works with inline grants or a grants file. Filtering applies only to logs. Each retained record is one write like `[warn] Using defaults` followed by a line feed. Granting `log` gives no direct stream access.

`exit(code)` requests cooperative shutdown. The CLI waits for cleanup, prints no return value or panic for the exit, and uses the low eight bits as the process status. Use 0–255 for portable statuses. An ordinary integer returned by `main` is still printed with a successful status. In a test, even `exit(0)` fails the case because the test body did not finish.

### Scoped file access

The [static files example](../../examples/static-files/main.voyd) turns `content/index.md` and `content/about.md` into two HTML files. From the repository root, run

```sh
cd examples/static-files
node ../../apps/cli/bin/vt.js run main.voyd \
  --grant fs.read_dir:content --grant fs.read:content \
  --grant fs.create_dir:dist --grant fs.write:dist
```

Expect `{"$variant":"Ok","value":2}` and open `dist/index.html` and `dist/about.html`. The placeholder renderer counts the UTF-8 bytes of each Markdown file, including frontmatter. Rerunning overwrites matching pages and leaves other files alone. Add `--runtime native` on Unix to run with Wasmtime.

Use one working-directory-relative directory per operation, including in a JSON grants file. Use slash-separated components like `site/content`. Omit the trailing slash in grants. Directory calls accept either `content` or `content/`. Absolute paths, empty components, `.`, `..`, backslashes, colons and NUL are rejected. Each grant covers exactly the named directory or its direct files. These grants cannot be delegated to an adapter or used as HTTP request grants.

A missing grant stops the program at the operation. With a grant, the call returns a Voyd `Result`. An out-of-scope path, a symlink in the path or a file with multiple hard links returns `EACCES`. Other errors include `ENOENT` for missing paths, `ENOTDIR` for a non-directory and `UTF8` for invalid text or entry names. Inspection checks the operation grant. The path is checked when the call runs.

Use directories whose parents you trust. Node checks each component by path, so another process able to replace a directory during an operation could race that check. The Unix native host opens each component relative to an open parent directory with symlink following disabled.

## Grants files

Use `--grants policy.json` for a reusable policy, a provider pin or an effectful method. Files are read only when explicitly selected. Keep grants and limits together in the file. The CLI rejects combinations with inline grants or limits, unknown fields and duplicate keys.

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

- `--max-tasks` counts child and detached tasks created over a run. `--max-output-bytes` counts UTF-8 bytes in stdout, stderr and log messages before filtering. Host-added log labels and line feeds are excluded. Each test has its own budget.
- Use `--request-max-tasks` and `--request-max-output-bytes` for individual requests.
- `--timeout-ms` sets a deadline per run or test, including synchronous guest loops. Node uses a worker. The native runner terminates the invocation process. HTTP listeners and callbacks do not support deadlines.

## Trust boundary

Grants control the guest's host calls. Choose trusted compiler inputs, Wasm artifacts, packages and host implementations. An empty capability row describes the contract. Platform providers and prebuilt JavaScript bindings execute with host privileges. Native builds can run Cargo build scripts. `build --target native --include-adapter <id>` links a provider and leaves its runtime permissions empty. A linked factory is initialized only when a grant selects its interface. Use process or OS isolation for untrusted host code and for hard memory limits.
