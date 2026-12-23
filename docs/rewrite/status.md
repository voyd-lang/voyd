# Voyd rewrite

Base `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f` on main, matching the historical audit. Initial status was clean except for the untracked `voyd-rewrite/` input directory. Work stays local on `drewy/voyd-rewrite`. The base holds the complete pre-rewrite suite and inventory.

## Baseline

- `npm ci --no-audit --no-fund` installed 974 locked packages. This host had only a bundled app Node which could not load native Rollup due to macOS library validation. Used standalone Node 24.11.1, npm 11.5.2. For JSPI use Node 26.15.1 here with `export PATH="$HOME/.local/share/voyd/node-v26.15.1/bin:$PATH"`.
- `npx turbo run build --filter=@voyd-lang/cli...` passed all seven tasks. Both the built SDK and `node apps/cli/bin/vt.js --run example.voyd` returned 1.
- `npm run test:tooling` passed 36. `npx vitest run tests/conformance/src/syntax.test.ts tests/conformance/src/wasm.test.ts` passed 5. `npx vitest run voyd-rewrite/language.test.ts -t 'Fixture integrity'` passed 4, filtered 276.
- Verify original bytes with `shasum -a 256 -c docs/rewrite/inputs.sha256`.

## Runnable checkout

Use Node 26 with JSPI, npm 11 and the locked dependencies. Run `npm ci --include=optional`, `npm run build`, then `node apps/cli/bin/vt.js --run example.voyd` for 42 or `npm run example` for [Reading Room](application.md). Use `npm run bundle:sources` after changing the bundled libraries. See [decisions](decisions.md), [coverage](checklist.md), [test migration](test-migration.md) and [measurements](values.md).

## Verified milestones

- The first Wasm path returned 42 through the public SDK and CLI. An invalid sibling gave a located error at 3:20 and status 1. The replacement now serves all compiler consumers.
- With no adapter override, prefix or measurement flag, `npx vitest run voyd-rewrite/language.test.ts` passed 277 and skipped the 3 opt-in budgets. `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'` passed all 3. The native command `node apps/cli/bin/vt.js test voyd-rewrite/language.voyd` passed 86 in each build. A deliberate failure in a temporary copy pointed to 13:3 and exited 1.
- A clean clone at b5ad68e6 passed input hashes, npm ci, check and `npm run release:check -- --all` with uncached tests, VSIX and offline package checks. Chrome 159 exercised the playground, Reading Room on desktop and touch, VX and installed packages in Vite development and production. All three checkout starters installed and built. An independently packaged adapter ran through the CLI and static SDK registry.
- In both modes, 115 temporary examples adapted from the reference compiled. Executed 114 wrappers in each mode, leaving the listener example compile-only in that check. Real loopback and browser integration cover the server. Independent SDK reviews included 53 language cases and three other applications. Task cleanup passed 81 response orderings and 28 suspension scenarios per mode.
- Public SDK timings against a build of the base revision led to typed Wasm local counters, bounded integral loops and direct scalar intrinsic calls. The million-iteration loop went from about 227 ms in the first rewrite to about 0.5 ms here.
- `npx vitest run tests/conformance/src` covers 524 checks across 261 cases in two modes and two adapter checks. Regressions include writable variant projections, callback identity and rows, witness conversions, effectful defaults, argument order and generic handlers. The compiler and SDK agreed on the diagnostic ranges of 70 independent examples in both modes.
- `npm run check` and `npm run test:uncached` passed after the adapter and callback changes. The SDK ran 56 extra callback programs in each mode, 34 returning 42 and 22 rejected as intended. Separate matrices covered 514 inference, 152 storage and 506 equality observations. Public Markdown contracts regenerate even when a local overload shares the external function name.
- The numeric matrix passed 496 checks in both modes combined. All 26 language-server tests passed. The VSIX installed in a fresh VS Code 1.151.1 profile and passed both Restricted Mode and trusted editor checks. Use `npm run test:editor --workspace voyd-vscode` with `VOYD_VSCODE` set to the editor CLI path.
- Repeated edits now reuse syntax while refreshing bindings and inferred signatures. Median analysis after an edit took 162 ms for 42,500 functions and 403 ms for 99,000 with the source language server. The distribution measured 133 ms and 353 ms. See [editor measurements](editor.md).
- One input now contributes one callback origin even through 512 successive branch joins. The Node SDK and CLI `--debug` show original Voyd call sites, verified on a nested panic in both modes and a Deno 2.9.10 smoke run.
- HTML variants can share a response union with JSON and explicit HTTP status values. Live web and Reading Room checks passed 7 tests. Five independent request fixtures agreed across both modes on 64 HTTP observations and 10 OpenAPI reads.
- Checked narrower implementation promises and recursive callbacks after exposing an unhandled capability through a returned record. In 130 independent SDK checks, 86 executed to 42 and 44 were rejected with source locations. The 514 inference checks still agree across modes.
- Generic diagnostics now retain source names across unrelated edits. Quoted members have exact token ranges, and implicit grouped projections no longer produce spurious references. All 30 editor tests passed. A replay of 8,456 editing states found no analyzer exceptions or invalid ranges.
- Resolved continuation control flow against selected call types and preserved continuation handles inside lexical scopes. The independent control-flow replay accepted 27 programs and rejected four in each mode.
- Generic trait dispatch preserves the declared bound through specialization. The 41-program independent trait replay agreed in both modes, including swapped union aliases and partial witnesses. The focused compiler, conformance, editor and frozen run passed 878 checks with only the three opt-in budgets skipped. `npm run check` passed.
- The language server passed 35 checks. In 192 additional completion requests each, source and distribution offered the expected members without mutating the original analysis. Both packaged servers passed IPC checks. The installed VSIX passed Restricted Mode and trusted checks for generic completion and type navigation.
- Matching wide union implementations now uses known trait arguments and ordinary input types. A temporary comparison with exhaustive lookup agreed on all 280 outcomes, messages and source ranges. Direct tuples, bound tuples, partial trait constraints, ambiguous overloads and static method values were checked in both modes through 16 alternatives. The 514 inference checks and 41-program trait review still pass.
- All 38 scope probes agreed with the expected outcomes in both modes after isolating the enclosing loop and function targets. The focused compiler, conformance and frozen run passed 861 checks, with three opt-in budgets skipped. `npm run check` passed.
- Task-local handler captures passed 15 independent storage cases and a replay of 14 scheduling, shared access and failure cases per mode. The 498 conformance checks and 51 focused host and runtime checks passed, including real cancellation of a suspended writer.
- Normalized formatting in 30 source files and compared parsed syntax before and after. Hashes and check passed. `npm run test:uncached` passed 17 workspace tasks, 820 Vitest and 29 native workspace cases, the grammar script, 11 tooling, 277 frozen, 6 source CLI and 9 distribution checks. Three budgets were skipped as intended.
- Nested loan checks follow translated operations and callbacks. The public SDK accepted 12 storage programs and rejected 26 conflicts with located access diagnostics in each mode. Replayed 514 inference and 152 storage cases, all passing. The portable suite passed 524 and `npm run check` passed.

## Next verification

Review remaining application and implementation risks, then run root, affected, browser, measured and distribution lanes against the final checkout. No release, push or deployment.
