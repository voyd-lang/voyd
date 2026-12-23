# Voyd changes

## Unreleased

- The new TypeScript compiler targets WasmGC through Binaryen. Use Node 26 for the CLI, build and tests.
- The [new language reference](voyd-rewrite/voyd-language-overview.md) describes the syntax and semantics used by the SDK, compiler, browser playground and editor.
- Source projects can begin with the CLI templates or the [Reading Room application](docs/rewrite/application.md).
- Earlier source and binaries are incompatible. Recompile dependencies with this toolchain. The [decision record](docs/rewrite/decisions.md) and [test audit](docs/rewrite/test-migration.md) explain the transition.

Earlier releases are available in Git history.
