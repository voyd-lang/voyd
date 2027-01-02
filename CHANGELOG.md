# Voyd changes

## Unreleased

- **Breaking change** — [VX](packages/vx/README.md) ships as `pkg::vx`. Use `pkg::vx::static::all` for static HTML, `pkg::vx::all` for managed applications and `pkg::vx::tree::Html<M>` for serializable data. The static and tree modules are unstable.
- **Breaking change** — [The prelude is smaller](packages/std/README.md#updating-existing-code). Import `Deque`, `FixedArray`, process exit and bit operations explicitly. Runtime checks live in `std::checks`, cancellation in `std::async` and I/O errors in `std::io`.
- The [standard library](packages/std/README.md) adds unstable numeric parsing, rune traversal, bytewise ordering, sequence transformations and [elementary math](packages/std/README.md#mathematics) for both float widths. Import `std::storage::raw` for the storage contract alone.
- [Byte streams](packages/std/README.md#streaming-bytes) support bounded reads and partial writes. The unstable standard streams and file adapters have independent `input.bytes`, `output.bytes`, `fs.read_at` and `fs.append` grants on both hosts.

- [Library attributes](packages/reference/docs/language.md#library-attributes) attach typed literal data to objects, unions, variants and fields. Derivations can require metadata, project arguments and filter repetitions. Excluded fields no longer impose generic bounds in filtered templates. Compiler attributes also accept the reserved `@voyd::` prefix.

- [Type spread](packages/reference/docs/language.md#type-spread) lets you write `{ ...Page }` for the visible fields of a `Page`. Use `{ ...Page, body?: String }` to make the body optional in a new structural type.

- [Declarative derivations](packages/reference/docs/language.md#declarative-derivations) generate ordinary methods and trait implementations for named objects and unions. Import `std::debug::Debug`, apply `@derive(Debug)` and inspect the result with `voyd expand`. The editor offers completion and navigation for generated methods. The compiler now bootstraps from the [v2 seed](packages/compiler/seed/README.md#provenance-of-v2).

- [Result and Optional](packages/reference/docs/language.md#transforming-results-and-optionals) now provide `map`, `then` and `else` without imports. Results also provide `map_error` and optionals provide `filter`. Existing free functions, including `and_then`, remain available.

- The [static starter](packages/reference/docs/language.md#build-a-static-blog) now renders full HTML documents and publishes pages in Voyd. [Migrate existing sites](packages/reference/docs/language.md#migrate-an-earlier-static-starter) from the JavaScript builder.
- [Directory entries](packages/reference/docs/language.md#directory-entries) now remember their parent directory. Use `entry.read_string()` or `entry.read_bytes()` to read a file and [`std::path`](packages/reference/docs/language.md#working-with-file-paths) to split filenames, change extensions and compute relative paths. Custom `fs::Read` implementations return `fs::EntryInfo` for each child.
- **Breaking change** — [Scoped file grants](apps/cli/README.md#scoped-file-access) now use `fs.read` for listing and reading and `fs.write` for creation, writing, rename and removal. Use `fs.read_file` or `fs.write_file` for file contents alone. Individual operations take exact paths or globs. Add `/**` to a group for recursive access. Node and native Unix support the same scopes.
- [Named profiles](apps/cli/README.md#named-profiles) select one complete policy with `--grants grants.json#build`. The VX static starter ships separate `dev`, `build` and `test` profiles. Inspect a program to see missing selectors and granted path patterns.

- **Breaking change** — [Managed VX applications](packages/reference/docs/language.md#run-an-application) use `run`, `Html` and `update(model, msg)`. Replace `run_input` and `run_view` with `run`. Apply `@derive(Messages)` to the message union and post from a handler such as `on_click={() => Msg::clear()}`. Put listener options on separate attributes such as `submit_options={event::options(prevent_default: true)}`. For serializable messages use [`tree::Html<M>`](packages/reference/docs/language.md#portable-frames).
- **Breaking change** — [Browser services](packages/reference/docs/language.md#mount-an-application) use dotted names such as `storage.read` and `time.sleep`. `routing` includes location and history. External navigation needs `navigation.external`. Use `timers` for subscriptions, separate from `time`. JS and Rust now offer separate sleep and clock grants.
- [Markup providers](packages/reference/docs/language.md#markup-providers) define tags and child conversions in libraries. VX accepts `Array<Html>` directly in child positions. [`pkg::vx::all`](packages/reference/docs/language.md#vx-reference) keeps event types, subscription helpers, styling and message delivery under `event`, `sub`, `css` and `messages`. Use `messages::post` for an existing message.
- The compiler infers lambda parameters from optional callback arguments, including callbacks that ignore their event.

- **Breaking change** — [VX components](packages/vx-dom/README.md#components) use UpperCamelCase functions. Remove `@element`, rename custom functions and tags to match, and use tags like `<button>` in place of generated builder names. Import `pkg::markdown::Markdown` for `<Markdown />`. Use the pure functions `pkg::vx::static::render_static` for fragments and `render_document` for complete pages. Remove the obsolete `vx.render` grant.

- The [Voyd compiler](packages/compiler/README.md) now builds itself from a pinned Wasm seed. Migrate `@voyd-lang/compiler` clients to [the SDK](packages/sdk/README.md#migrating-tools). The CLI, playground and editor use the same language implementation. Use Node 26 and npm 11 for development.
- The [new language reference](packages/reference/docs/language.md) describes the syntax and semantics used by the SDK, compiler, browser playground and editor.
- [Collection APIs](packages/std/README.md#indexed-collections) now distinguish optional reads with `array[i]` from checked reads that panic with `array.at(i)`. Call methods directly on `FixedArray` instead of importing `std::fixed_array::fns`. Both `Array` and `Dict` accept a [capacity estimate](packages/std/README.md#reserving-space).
- `obj` declares an object. Fields and `impl` methods [inherit their parent's visibility](packages/reference/docs/language.md#visibility-and-exports). Override it with `priv` or `pub`. Module exports require `pub`.
- The [CLI](apps/cli/README.md) uses subcommands. `run`, `serve` and `inspect` accept source and Wasm. Host operations require explicit grants, and HTTP handlers have their own permissions and budgets. Publishing OpenAPI is opt-in.
- The SDK and CLI share operation, capability and adapter grants. Use generated bindings or stable IDs. A program receives no adapter's delegated permissions.
- Source projects can begin with the CLI templates or the [Reading Room application](examples/reading-room/README.md).
- Earlier source and binaries are incompatible. Recompile dependencies with this toolchain. The [decision record](docs/architecture/decisions/README.md) and [coverage checklist](docs/testing/language-coverage.md) explain the transition.

Earlier releases are available in Git history.
