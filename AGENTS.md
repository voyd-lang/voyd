# Working on Voyd

When starting work in a new worktree, pull the latest main by default with `git pull --ff-only origin main`.

Use Node 26 and npm 11. Run commands from the repository root. On a fresh checkout run `npm ci`, then `npm run build` before the full test suite. Use `node apps/cli/bin/vt.js` to run current sources. After `npm run install:global`, `vt` follows this checkout and its Git worktrees. `voyd` uses the installed snapshot.

## Preserve these contracts

- Put new observable language behavior in [conformance](docs/testing/conformance.md).
- Fix the underlying bug before considering a call-site workaround. Keep typing decisions in semantics. Wasm codegen consumes [ProgramCodegenView](docs/architecture/codegen-semantics-boundary.md). Use the [SDK](packages/sdk/README.md) for public integration and [SDK analysis](packages/sdk/src/analysis.ts) for tools that need no backend.
- JavaScript and native Wasmtime share the [Wasm ABI](packages/lib/src/lib/abi.ts). Preserve published capability and operation IDs across refactors. Check both hosts when the contract changes.

## Read by task

- Before writing Voyd, including fixtures and examples, read the [quick reference](docs/agent-voyd-quick-reference.md) and follow its API conventions. Use the [docs index](docs/README.md) for subsystem guides.
- When adding or changing std effects, [group operations by caller needs](packages/std/README.md#designing-public-effects). Check both a narrow use and a common combination in exported signatures.
- After changing bundled std, web or SDK worker code, run `npm run bundle:sources` before isolated checks. Root build, check and test already do this. For standard host contract changes, refresh the bundle before `npm run generate:grants`.
- In TypeScript, put the main export first and use a named options object for more than three parameters.

## Verify the change

- Before adding, moving or expanding tests, read [ownership](docs/testing/ownership.md). Cover regressions in one layer and reuse expensive fixtures. After adding, moving or deleting test files, run `npm run update:test-inventory`, resolve every `needs-review`, then run `npm run check:test-inventory`.
- Iterate with `npx vitest run <path>` or `node apps/cli/bin/vt.js test <path>`. For code or test changes run `npm run check` and `npm test` before handoff. For prose-only changes check affected links and examples.
- See [testing](docs/testing/README.md) for additional suites. Rust, portable Wasmtime, adapters, installed packages, browser and performance checks have separate commands.
- File unrelated, user-impacting bugs or important gaps in Linear with the `codex` label. Mention concrete refactoring opportunities and a suggested direction in the handoff.
