# Rewrite verification

The local branch is `drewy/voyd-rewrite`. Work began at `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f` with only the six supplied inputs untracked. The clean installation, build and product checks below used implementation commit `bd2e4dcd603a89db2d94a08de5d292ad18283c25` on macOS arm64 with Node 26.15.1 and npm 11.5.2. The [decision record](decisions.md), [coverage checklist](checklist.md) and [migration map](test-migration.md) give the rationale and individual tests. No publication or deployment is part of these checks.

## Start here

In an installed checkout, launch [Reading Room](application.md) with `npm run example`. Visit [the app](http://127.0.0.1:3000/), choose Paris, then London. [Book 2](http://127.0.0.1:3000/api/books/2?paris=true) returns Le Verger with three available and two remaining. An [invalid query](http://127.0.0.1:3000/api/books/2?paris=maybe) returns 400 with the path `$.query.paris`. The [OpenAPI document](http://127.0.0.1:3000/openapi.json) describes both API routes. Stop the server with Ctrl+C.

Use a second terminal to run one native test, run a file with mapped stack frames or install the extension. Trust the project in VS Code for semantic tooling. See [editor setup](editor.md) for other LSP clients.

```sh
node apps/cli/bin/vt.js test examples/reading-room --exact "previewing the last copy keeps the original shelf"
node apps/cli/bin/vt.js --run --debug example.voyd
npm run package --workspace voyd-vscode
code --install-extension apps/vscode/dist/voyd-vscode.vsix
code examples/reading-room
```

On the Mac used for verification, a signed editor and the built extension are already installed in a dedicated directory. From the checkout, use the following commands instead of installing the VSIX again. They keep the default VS Code profile separate and select the tested Node version for this shell.

```sh
export PATH="$HOME/.local/share/voyd/node-v26.15.1/bin:$PATH"
editor="$HOME/.local/share/voyd/editor"
export VOYD_VSCODE="$editor/code"
"$VOYD_VSCODE" --user-data-dir "$editor/profile" --extensions-dir "$editor/extensions" examples/reading-room
```

## Reproduce from a local clone

Start in the original checkout with Node 26 and npm 11 on the path. On the verification machine, `export PATH="$HOME/.local/share/voyd/node-v26.15.1/bin:$PATH"` selects that runtime. The branch is local. Use an empty destination directory.

```sh
git clone --no-local --single-branch --branch drewy/voyd-rewrite . ../voyd-verified
cd ../voyd-verified
unset VOYD_THROUGH VOYD_MEASURE VOYD_CONFORMANCE_ADAPTER
shasum -a 256 -c docs/rewrite/inputs.sha256
npm ci --include=optional
npm run check
npm run build
npm test
npm run test:rewrite
npm run test:rewrite:measure
node apps/cli/bin/vt.js test voyd-rewrite/language.voyd
node apps/cli/bin/vt.js test voyd-rewrite/language.voyd --opt
VOYD_STORAGE_REPORT=/tmp/voyd-storage.json npm run test:perf
npm run release:check -- --all
```

The release check cleans generated outputs, forces the builds and workspace tests, reruns the root checks, packages the extension and inspects archives locally. For an independent check of the unmodified harness, run `npx vitest run voyd-rewrite/language.test.ts`, then `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'`.

The following commands require loopback access, Chrome and the VS Code CLI. Set `VOYD_BROWSER` and `VOYD_VSCODE` to the respective executable paths if necessary. The editor check installs the packaged extension into an isolated profile and opens temporary windows.

```sh
npm run test:browser
VOYD_BROWSER_TEST=1 npm run test:distributions
npm run test:editor --workspace voyd-vscode
export TURBO_SCM_BASE=c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f
export TURBO_SCM_HEAD=HEAD
npx turbo run build test --affected --dry=json
npm run build:affected
npm run test:affected
git status --short
```

## Results

All six input hashes matched. The initial check ran 15 uncached typecheck tasks plus root TypeScript, lint and inventory checks. A forced rebuild ran all 12 build tasks. The affected graph against the original base selected 12 builds and 17 workspace tests. Both affected commands passed. All release archives passed inspection, covering 12 npm packages, the VSIX and a separate comparison of four generated Markdown adapter files. The checkout and clone produced the same 764 output files. The only byte difference was the VSIX archive, which had different ZIP timestamps and 15 identical file contents.

| Deterministic lane | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Portable conformance, 265 cases in two modes plus two adapter checks | 532 | 0 | 0 |
| Compiler, JS host, SDK, shared library | 148 | 0 | 0 |
| Language server, CLI, site | 54 | 0 | 0 |
| VX DOM, package adapter, Markdown | 45 | 0 | 0 |
| Integration | 75 | 0 | 0 |
| Native std, web and semver packages | 29 | 0 | 0 |
| Release and test tooling | 11 | 0 | 0 |
| Frozen Vitest suite | 277 | 0 | 3 |
| Source CLI processes | 6 | 0 | 0 |
| Built CLI, installed bin layout, standalone and VS Code language servers | 9 | 0 | 0 |
| **Total** | **1,186** | **0** | **3** |

The grammar and indentation script passed separately. The total counts test cases reported by the runners. It excludes nested assertions and repeat runs. The source CLI suite launches separate processes to exercise discovery, diagnostics, explicit grants, package lookup and exit status. It took about 20 seconds here. The 17 workspace tasks took about eight seconds in parallel.

- **Frozen and native suites.** Direct and named commands agreed. All three opt-in budgets passed with 277 cases filtered by name. The native file passed all 86 tests in each mode, with zero failures or skips. The CLI suite compares titles to source declarations. A temporary copy with the first assertion changed to `assert(false)` reported `Basics / a block gives its last value`, a Voyd panic at 13:3, a source excerpt and status 1 in both modes.
- **Host and tools.** The Deno 2.9.10 SDK returned 42 from an ordinary function and from an attached task in both modes. A division by zero produced the original source frame at 1:32. See [the runtime boundary](abi.md) for handler identity, lifetime, suspension and isolation. [The editor guide](editor.md) covers the installed extension and the optional large-project benchmarks.
- **Web and browser.** Chrome 159 ran the playground, docs and library checks. Reading Room passed debug and optimized checks at widths 1280 and 390 with typed click messages, disabled controls and no console errors. The Chromium VX probe passed with three other tests name-filtered. Those three run in ordinary integration. Ten local archives installed in an isolated consumer that exercised the CLI, SDK, Markdown adapter and Vite development and production browser imports. The installed VSIX passed Restricted Mode and trusted workspace checks in VS Code 1.151.1.
- **Counters.** All 11 [performance checks](values.md) passed. In both modes peak live frames stayed at one from 1,024 to one million tail calls. Non-tail controls reached 9 and 65, and overlapping suspended computations reached 52. Dictionary updates made zero full copies with one owner and one with a retained snapshot at both tested lengths. Two separately updated copies caused two full copies. The linked report includes growth, entries copied, allocated and peak table bytes and the timing comparison with the base.

## Scope and choices to review

The [typed backend](../architecture/codegen-semantics-boundary.md) uses Binaryen and WasmGC for all Voyd bodies. WasmGC owns values and suspended frames. The embedding supplies scheduling and host interfaces. There is one compiler. The base commit retains the displaced implementation and tests. The workspace, Binaryen helpers, product entry points, rendering, packaging and editor infrastructure serve the redesigned language.

- Suspended work requires an embedder that drives one-shot requests. Cancellation is cooperative. Grant operations and adapters explicitly. Use process or worker isolation for untrusted programs needing hard resource limits. A host adapter is trusted JavaScript.
- Both zero signs share a dictionary key, as do all NaNs. The compiler exports no linear memory by default. These policies are provisional.
- Fixed storage for an effectful callback needs a visible row bound. An inherited resumable operation needs a matching child answer type. [External adapter schemas](data.md) in ABI v1 use named records for tuples and exclude recursive signatures. The ordinary typed data interfaces support recursive data.
- Analysis reports the first blocking diagnostic per graph. Highly ambiguous generic union matches can require combinatorial search. [The decision record](decisions.md) gives the recursion limits and inference rules. All requested acceptance checks passed.
