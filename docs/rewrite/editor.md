# Editor support

## Run from a clean checkout

Run these commands at the repository root. The install step generates the
compiler's bundled library sources. After changing those sources, run
`npm run bundle:sources` before rebuilding.

```sh
npm ci
npm run package --workspace voyd-vscode
code --install-extension apps/vscode/dist/voyd-vscode.vsix
code example.voyd
```

To use another editor, build the language server and its dependencies, then
configure an LSP client to start the server over standard input and output.

```sh
npx turbo run build --filter=@voyd-lang/language-server...
node packages/language-server/dist/server.js --stdio
```

The source entry is also available through
`node --conditions=voyd-source --import tsx packages/language-server/src/server.ts --stdio`.
The server waits for the client's LSP initialize request.

## Try it

Open this as a new `.voyd` file in a trusted workspace. In Restricted Mode
the extension supplies syntax and indentation. It waits for workspace trust
before starting the server and reading project dependencies.

```voyd
trait Clock
  fn now(self) -> i64

fn tick(): (Clock) -> i64
  Clock::now()
```

Use **Go to Definition** on each part of `Clock::now()`. The owner goes to
the trait and the operation goes to the method. Hover over `now` to see the
signature. Delete `now()` and request completions after `Clock::`. Restore
the call and change the return type of `tick` to `bool` to see a compiler
diagnostic. Undo the edit to clear it.

Open [Reading Room's entry file](../../examples/reading-room/src/main.voyd)
and try the same commands on `req.query.paris`. Each field leads to its own
declaration in `BookRequest`. Inside the view, request completions after
`book.` or `Selection::`. An unfinished `<but` offers `button` and the prefix
`<button dis` offers `disabled`. The visible `@element` functions supply the
tag names and attribute labels, including those from a custom library.

Try this second example with the cursor on `first` in the last line.
**Go to Definition** points to the `let` binding. **Go to Type Definition**
points to `Ticket`, the payload of the optional. Delete `title` and ask for
completion after `?.`, then try typing `keep(items)[0]?.` directly.

```voyd
object Ticket { title: String }

fn keep<T>(value: T) -> T = value

fn first_title(items: Array<Ticket>) -> Optional<String>
  let first = keep(items)[0]
  first?.title
```

## Decisions and limits

- The server uses the compiler's `analysis.js` API, the shared package resolver
  and the same source reader as the SDK. It checks open text ahead of disk
  contents. It never starts Binaryen, executes the program or loads a host adapter.
- VS Code starts the bundled server over IPC. Both the VSIX and the site use
  the grammar in `packages/lib/assets`. The extension serves compiler-bundled
  source over a read-only `voyd-library:` URI. Other LSP clients need a content
  provider using the `voyd/readLibrary` request to open those targets.
- Source spans are UTF-16 offsets. Definitions and references use token ranges,
  including separate names in qualified paths and the full spelling of
  single-quoted field names. Completion inserts the necessary quotes.
  Inferred signatures and diagnostics use source-level generic names.
  Rename checks the edited graph
  with the compiler and verifies that all occurrences still resolve to the same
  declaration. It preserves import aliases and skips renaming modules, bundled
  definitions and external dependency declarations.
- A handler clause links to the selected operation, including generic and
  aliased traits. A call to `tail` or `resume` links to the clause's
  continuation binding. Hover shows its argument and result types. Structural
  fields retain their declaration sites through generic wrappers while
  identical layouts share compiled specializations.
- The analysis covers modules reachable from an entry file. Unconnected source
  files can be checked on their own. References and rename are scoped to this
  graph. Auto-import quick fixes check sibling modules and verify the proposed
  import against the compiler. Completion uses visible declarations, explicit
  imports and compiler-exported names.
- A member request asks for the checked receiver at one token. It sees narrowed
  types, instantiated fields, visible implementations and trait dependencies.
  When the call is still incomplete, several overloads can contribute possible
  inputs. A successful selection takes precedence. The parser supplies missing
  delimiters for temporary edits, including closing tags in nested HTML. The
  server tries up to eight parses per edit. It can fall back to the enclosing
  block when finding names. With a dangling member operator, hover and definition
  can use a copy in which spaces replace that operator. These edits never
  enter the diagnostic stream or a rename.
- An editor change, close or file watcher event invalidates project results.
  The next query checks the graph again. Byte-identical source text can reuse
  its parsed tree, declaration text, path tokens and line offsets. Each analysis
  resolves imports and infers types from the current graph. Inferred signatures
  use the declaration’s own generic parameters across calls at different types.
  Semantic checking is synchronous, and
  compiler diagnostics stop at the first blocking error per graph. Large edits
  can delay the next query while this check runs.

## Verify

```sh
npm test --workspace @voyd-lang/language-server
npm test --workspace voyd-vscode
npm run typecheck --workspace @voyd-lang/language-server
npm run typecheck --workspace voyd-vscode
npx turbo run build --filter=@voyd-lang/language-server...
npm run package --workspace voyd-vscode
VOYD_LSP_RUNTIME=dist npx vitest run packages/language-server/src/__tests__/server.test.ts
VOYD_LSP_RUNTIME=vscode npx vitest run packages/language-server/src/__tests__/server.test.ts
```

The same JSON-RPC client exercises source and distribution entry points.
It verifies versioned diagnostics, an incremental repair, definition ranges,
generic handlers, continuation hover, operation and HTML attribute completions,
bundled library reads and a clean shutdown.
The extension tests tokenize Voyd and Markdown with a TextMate engine and
exercise editor indentation rules. The IPC probe launches the bundled server
directly.

To test installation and editor behavior, run the following with the VS Code
CLI on the path. Set `VOYD_VSCODE` to the executable if it has another name.

```sh
npm run test:editor --workspace voyd-vscode
```

This opt-in check opens two short-lived VS Code windows. It installs the VSIX
in a temporary profile and opens a generated project. The first run checks
Restricted Mode and the second enables trust only in the disposable profile.
The test sends actual editor commands for hover, trait and generic result
completion, definition and type navigation, a read-only library document,
and error recovery on an incremental edit. It
requires a report from inside each extension host. Both modes passed locally
with VS Code 1.151.1 on macOS arm64.

## Opt-in latency benchmark

The scheduled workflow runs two sizes. Run each command separately for
independent process memory measurements.

```sh
VOYD_LS_PERF_LEAF_COUNT=500 VOYD_LS_PERF_FUNCTIONS=85 VOYD_LS_PERF_EDIT_RUNS=5 VOYD_LS_PERF_MIN_SPEEDUP=1.5 npm run bench:editor --workspace @voyd-lang/performance-tests
VOYD_LS_PERF_LEAF_COUNT=1100 VOYD_LS_PERF_FUNCTIONS=90 VOYD_LS_PERF_EDIT_RUNS=5 VOYD_LS_PERF_MIN_SPEEDUP=1.5 npm run bench:editor --workspace @voyd-lang/performance-tests
```

Each edit changes a dependency's code and documentation. The benchmark
compares diagnostics and hovers with a clean analysis and checks that hover
shows the new revision. The 1.5× gate compares median clean and post-edit
analysis times. Peak RSS covers the benchmark process holding both analyses.
The retired coordinator's worker and cache counters have no equivalent here.

Local measurements with Node 26.15.1 on macOS during the rewrite follow.
Timing and peak memory vary with the machine and compiler revision.

| Entry and leaf modules | Functions in leaves | Median clean | Median post-edit | Median hover | Speedup | Peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 501 | 42,500 | 327 ms | 162 ms | 2.9 ms | 2.02× | 1,025 MiB |
| 1,101 | 99,000 | 797 ms | 403 ms | 6.7 ms | 1.98× | 2,430 MiB |

Before caching syntax, median post-edit times on these workloads were 233 ms
and 556 ms. To measure the built language server, first run `npm run build`,
then use the same environment variables with
`node tests/performance/scripts/language-server.mjs`. That run measured
133 ms and 353 ms after edits, with speedups of 1.93× and 1.70×.
