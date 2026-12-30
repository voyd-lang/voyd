# Voyd changes

## Unreleased

- [Library attributes](packages/reference/docs/language.md#library-attributes) attach typed literal data to objects, unions, variants and fields. Derivations can require metadata, project arguments and filter repetitions. Excluded fields no longer impose generic bounds in filtered templates. Compiler attributes also accept the reserved `@voyd::` prefix.

- [Type spread](packages/reference/docs/language.md#type-spread) lets you write `{ ...Page }` for the visible fields of a `Page`. Use `{ ...Page, body?: String }` to make the body optional in a new structural type.

- [Declarative derivations](packages/reference/docs/language.md#declarative-derivations) generate ordinary methods and trait implementations for named objects and unions. Import `std::debug::Debug`, apply `@derive(Debug)` and inspect the result with `voyd expand`. The editor offers completion and navigation for generated methods. The compiler now bootstraps from the [v2 seed](packages/compiler/seed/README.md#provenance-of-v2).

- **Breaking change** — [VX components](packages/vx-dom/README.md#components) use UpperCamelCase functions. Remove `@element`, rename custom functions and tags to match, and update direct builder calls such as `vx_button` to `HtmlButton`. Standard tags like `<button>` still work. Import `pkg::markdown::Markdown` for `<Markdown />`. Use `std::vx::render_static` with `--grant vx` to produce HTML in Voyd.

- The [Voyd compiler](packages/compiler/README.md) now builds itself from a pinned Wasm seed. Migrate `@voyd-lang/compiler` clients to [the SDK](packages/sdk/README.md#migrating-tools). The CLI, playground and editor use the same language implementation. Use Node 26 and npm 11 for development.
- The [new language reference](packages/reference/docs/language.md) describes the syntax and semantics used by the SDK, compiler, browser playground and editor.
- [Collection APIs](packages/std/README.md#indexed-collections) now distinguish optional reads with `array[i]` from checked reads that panic with `array.at(i)`. Call methods directly on `FixedArray` instead of importing `std::fixed_array::fns`. Both `Array` and `Dict` accept a [capacity estimate](packages/std/README.md#reserving-space).
- `obj` declares an object. Fields and `impl` methods [inherit their parent's visibility](packages/reference/docs/language.md#visibility-and-exports). Override it with `priv` or `pub`. Module exports require `pub`.
- The [CLI](apps/cli/README.md) uses subcommands. `run`, `serve` and `inspect` accept source and Wasm. Host operations require explicit grants, and HTTP handlers have their own permissions and budgets. Publishing OpenAPI is opt-in.
- The SDK and CLI share operation, capability and adapter grants. Use generated bindings or stable IDs. A program receives no adapter's delegated permissions.
- Source projects can begin with the CLI templates or the [Reading Room application](examples/reading-room/README.md).
- Earlier source and binaries are incompatible. Recompile dependencies with this toolchain. The [decision record](docs/architecture/decisions/README.md) and [coverage checklist](docs/testing/language-coverage.md) explain the transition.

Earlier releases are available in Git history.
