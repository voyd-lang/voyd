# Editor support

## Run from a clean checkout

Run these commands at the repository root with Node 26 and npm 11. Use
VS Code [1.88](https://code.visualstudio.com/updates/v1_88#_electron-28-update)
or newer for the WasmGC analyzer. After changing bundled sources, run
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

Remove `: (Clock)` from `tick` and choose **Refactor… → Make inferred effects
explicit** anywhere in the function. The server inserts the inferred row
after the parameter list. It writes `: ()` for a pure function and keeps
`open` for forwarded callback effects. For an exported function missing a
required row, use the same action from **Quick Fix…** on the function name.

Now change `: (Clock)` to `: ()`. Choose **Quick Fix… → Add missing effects
to declaration** on the underlined call or on `tick`. The action adds all
missing effects in one edit, preserving existing entries and keeping `open`
last. You can also choose it from **Refactor…** in the function.

In a return type such as `Result<Array<i32>, IoError>`, type `IoE` and select
`IoError` from `std::io` to insert `use std::io::IoError`. If you've already
typed the full name, choose **Quick Fix… → Import std::io::IoError** on the
unknown type diagnostic. Other errors in the function can stay while you
fix the import.

Open [Reading Room's entry file](../examples/reading-room/src/main.voyd)
and try the same commands on `req.query.paris`. Each field leads to its own
declaration in `BookRequest`. Inside the view, request completions after
`book.` or `Selection::`. An unfinished `<but` offers `button` and the prefix
`<button dis` offers `disabled`. Visible UpperCamelCase components supply their own
tag names and attribute labels. An import such as `use src::parts::Badge as Tile`
offers `<Tile` and navigates to the declaration of `Badge`.

Try this second example with the cursor on `first` in the last line.
**Go to Definition** points to the `let` binding. **Go to Type Definition**
points to `Ticket`, the payload of the optional. Delete `title` and ask for
completion after `?.`, then try typing `keep(items)[0]?.` directly.

```voyd
obj Ticket { title: String }

fn keep<T>(value: T) -> T = value

fn first_title(items: Array<Ticket>) -> Optional<String>
  let first = keep(items)[0]
  first?.title
```

## Derivations

Complete imported or local templates in `@derive(...)`. Follow a name in the attribute to its definition. Generated members appear in instance and associated function completions. A generated call's hover identifies the template, and Go to Definition points to the application, field or variant that supplied the method. Find References distinguishes generated symbols anchored on the same token. Rename is disabled on generated calls. Change the template or declaration instead. Use `voyd expand src/main.voyd` to see [all generated implementations](../packages/reference/docs/language.md#inspecting-and-troubleshooting).

For [library attributes](../packages/reference/docs/language.md#library-attributes), complete names after `@` or inside `has(...)` and `attr(...)`. Projected arguments come from the declared parameters. Hover and Go to Definition follow the original declaration through imports. Rename on an alias updates the local spelling and its uses. Rename on the declaration leaves independent aliases intact.

## Decisions and limits

- The server opens a synchronous [SDK analysis session](../packages/sdk/README.md#editor-analysis).
  The [Voyd analyzer](../packages/compiler/src/analysis.voyd) checks open
  text ahead of disk contents through the SDK source reader and package resolver.
  The installed extension ships the verified analyzer and standard library.
  Queries never emit Wasm, start Binaryen, execute the program or load a host adapter.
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
  graph. After you type a prefix, completion offers public names from sibling
  modules and bundled libraries. Names in scope take precedence. When multiple
  modules export the same name, choose the import path you want. Quick fixes
  check that the compiler resolves the use to the imported declaration.
- Type `pkg::` to see installed and configured packages. In a grouped import
  such as
  `use pkg::markdown::{ markdown, parse_fron }`, completion offers matching
  exports and skips earlier selections in the group.
- After a syntax error, the editor keeps the original diagnostic and tries
  to resume at the next statement or declaration. It can still report type
  errors in the same function and in other declarations. A broken declaration
  header can prevent the editor from checking its body. For a short `=` body
  with an explicit result, the editor can keep the header while you finish
  the expression. Recovery never replaces the last successful check.
- A member request asks for the checked receiver at one token. It sees narrowed
  types, instantiated fields, visible implementations and trait dependencies.
  When the call is still incomplete, several overloads can contribute possible
  inputs. A successful selection takes precedence. The parser supplies missing
  delimiters for temporary edits, including closing tags in nested HTML. The
  server tries up to eight parses per edit. It can supply a temporary clause
  for an unfinished condition such as `if entry.is` or fall back to the enclosing
  block when finding names. With a dangling member operator, hover and definition
  can use a copy in which spaces replace that operator. These edits never
  enter the diagnostic stream or a rename.
- After a change, close or file watcher event, the server validates the
  inputs of each requested project, including missing files and package
  roots. It can reuse the result of checking a proposed rename when the
  applied text and all other inputs match. It keeps up to three analysis
  sessions warm across entry files. Closing the last document releases them.
- Diagnostics wait 20 ms after the most recent edit. The server checks the
  edited document first, merges diagnostics across open projects and clears
  stale errors. A new edit cancels unfinished work between projects. Each
  individual check is synchronous, so a large change to imports, types or
  call relationships can still delay a request. The
  [incremental checker](../packages/compiler/IMPLEMENTATION.md#semantic-dependencies)
  reuses compatible signatures and independent bodies. Hover and definition
  can still work in independent functions after an error.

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
with the shipped analyzer in VS Code 1.88.0 on macOS arm64.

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
Measure the retained project separately, with no simultaneous clean analysis.

```sh
VOYD_LS_PERF_LEAF_COUNT=1100 VOYD_LS_PERF_FUNCTIONS=90 VOYD_LS_PERF_EDIT_RUNS=15 node --expose-gc --conditions=voyd-source --import tsx tests/performance/scripts/language-server.mjs --retained
```

To measure a positional parameter rename, applying its edits, introducing an
unknown name and repairing it, run the interactive benchmark. Use `--fields`
to give each leaf an import of a shared object and read its fields. The last
command adds a chain of calls that propagate an inferred effect. All three
check the edits, diagnostics and final effect row. They time the in-memory workspace
API, excluding client transport, the diagnostic timer and disk access for
project sources.

```sh
VOYD_LS_PERF_LEAF_COUNT=1100 VOYD_LS_PERF_FUNCTIONS=90 npm run bench:editor --workspace @voyd-lang/performance-tests -- --interactive
VOYD_LS_PERF_LEAF_COUNT=500 VOYD_LS_PERF_FUNCTIONS=85 npm run bench:editor --workspace @voyd-lang/performance-tests -- --interactive --fields
VOYD_LS_PERF_LEAF_COUNT=1 VOYD_LS_PERF_EFFECT_DEPTH=10000 npm run bench:editor --workspace @voyd-lang/performance-tests -- --interactive
```

The [editor comparison](../apps/benchmarks/results/editor-analysis/README.md)
includes the previous server, cold latency, post-edit medians and memory
after closing the workspace. To measure built packages, run `npm run build`
and omit `--conditions=voyd-source --import tsx`.
