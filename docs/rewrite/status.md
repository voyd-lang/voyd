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

- The first Wasm path returned 42 through the SDK and CLI. An invalid sibling gave a located error at 3:20 and status 1. The new compiler now serves every product. The pre-rewrite code and tests live in Git.
- With no adapter override or filters, `npx vitest run voyd-rewrite/language.test.ts` passed 277 and skipped 3 opt-in budgets. `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'` passed all 3. `node apps/cli/bin/vt.js test voyd-rewrite/language.voyd` passed 86 in each build. A deliberate failure in a temporary copy pointed to 13:3 and exited 1.
- A clean clone at 89cc0046 passed input hashes, npm ci, check and `npm run release:check -- --all` with all 17 uncached workspace tasks, VSIX, offline package checks and installed browser consumers. Both affected lanes passed against the audited base.
- A direct invocation of a sibling callback field now has the same access as reading the field first, including through structural constraints. The combined compiler, language server, portable and frozen run passed 932 checks with the three budgets disabled. This includes 263 portable cases in two modes plus two adapter checks.
- Independent SDK reviews compiled 115 contextualized guide examples and ran 114 in each mode, leaving the listener example compile-only there. Loopback tests cover serving. Separate checks included 53 new language programs, three more applications, 496 numeric, 514 inference and 152 storage observations.
- Checked 41 independent trait programs in each mode. A bounded comparison of unordered union matching against exhaustive search agreed on all 280 outcomes, error messages and ranges. Direct and bound tuples, partial constraints, ambiguous overloads and static method values were exercised through 16 alternatives.
- Replayed 81 host response orderings, 28 suspension scenarios and 15 task capture programs per mode. Access checks follow translated requests, generic operations and forwarded callbacks. The SDK accepted 12 loan programs and rejected 26 conflicts in each mode. The focused compiler, editor, runtime, conformance and frozen run passed 974 checks. `npm run check` passed.
- The language server passed 35 tests. A replay of 8,456 editing states found no analyzer exceptions or invalid ranges. Source and distribution passed 192 completion probes each. VS Code 1.151.1 ran the installed VSIX in Restricted Mode and a trusted workspace. Node, Deno and CLI `--debug` recovered original Voyd source locations.
- Public SDK timings against the base led to typed Wasm locals, direct scalar imports and bounded integral loops. The million-iteration loop improved from about 227 ms in the first rewrite to about 0.5 ms. [Storage measurements](values.md) and [editor timings](editor.md) explain methodology and limits.
- Live Reading Room and web tests passed 7 checks. Five other request fixtures agreed across both modes on 64 HTTP observations and 10 OpenAPI reads. All three generated starters installed, checked, tested and built valid Wasm outside the repository. Chrome 159 passed the server starter, Vite dev and preview, plus desktop and touch Reading Room in debug and release without console errors.

## Next verification

Recheck final package and runtime behavior, then run root, affected, browser, measured and clean distribution lanes. Only the immutable input files have original trailing blank lines in a diff against main. No release, push or deployment.
