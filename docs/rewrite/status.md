# Voyd rewrite

Base `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f` on main, matching the historical audit. Initial status was clean except for the untracked `voyd-rewrite/` input directory. Work stays local on `drewy/voyd-rewrite`. The base holds the complete pre-rewrite suite and inventory.

## Baseline

- `npm ci --no-audit --no-fund` installed 974 locked packages. This host had only a bundled app Node which could not load native Rollup due to macOS library validation. Used standalone Node 24.11.1, npm 11.5.2. For JSPI use Node 26.15.1 here with `export PATH=/private/tmp/voyd-tools:$PATH`.
- `npx turbo run build --filter=@voyd-lang/cli...` passed all seven tasks. Both the built SDK and `node apps/cli/bin/vt.js --run example.voyd` returned 1.
- `npm run test:tooling` passed 36. `npx vitest run tests/conformance/src/syntax.test.ts tests/conformance/src/wasm.test.ts` passed 5. `npx vitest run voyd-rewrite/language.test.ts -t 'Fixture integrity'` passed 4, filtered 276.
- Verify original bytes with `shasum -a 256 -c docs/rewrite/inputs.sha256`.

Next is the new parser, semantic contract and executable Wasm path. No redesigned programs run yet.

## First source to Wasm path

The new parser reads 233 declarations and 86 tests in the original file. The linker resolves the source and bundled dependencies. `node apps/cli/bin/vt.js --run example.voyd` returned 42. The SDK compiled and validated a local plus conditional in both modes and returned 42. An invalid i32 argument pointed to false at 3:20 and the CLI exited 1. Compiler typecheck passed. Frozen Wasm export passed; million-call fixture still blocked on Input::depth lookup. Continue in packages/compiler/src/semantics for call resolution, dynamic dispatch, rows and value lowering. External npm location as above. Run `npm run bundle:sources` after std/web edits.

## Complete first acceptance run

- The fresh typed pipeline now handles the unmodified test pair end to end. With adapter override, prefix and measurement unset, `npx vitest run voyd-rewrite/language.test.ts` passed 277 and skipped the 3 opt-in budgets. `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'` passed all 3.
- `node apps/cli/bin/vt.js test voyd-rewrite/language.voyd` passed all 86 native tests in debug and with `--opt`. Replacing the first assertion in a temporary copy produced exit 1 and a caret at 13:3.
- Earlier intermediate failures in qualified lookup, `with` and `try` are resolved. The reference and independent regressions remain authoritative for gaps. Open work includes exact dynamic receiver evidence for trait assignment, inference with open callback and array types, product integration, independent review, cleanup, full clean-checkout verification and measurements. The decision log and test migration map live alongside this file.

## Product cutover

The first complete root run passed 17 workspace tasks including 234 portable checks, 53 integration checks and 29 native library tests. Source and built CLI processes, dist bins, standalone and bundled language server, tooling and the complete frozen checks passed. Compiler codegen tests were a separate 12 passing lane, now included directly in compiler tests. Independent probes exposed generic declaration and default checking, mutable receiver replacement, custom generic keys, inferred union returns and control escaping from handlers. Regressions for those now pass. Real Reading Room on loopback, desktop and mobile Chrome completed hydration and typed events.

The current stage is adversarial language and distribution review. Continue with operation-specific inferred effect propagation, exclusivity across handlers, nested generic inference and clean packaging. The source export condition is now `voyd-source`. Use `npm run example` or `node apps/cli/bin/vt.js --run example.voyd`. Fresh CI and inventory work remains in progress.

## Independent review

All 53 focused public SDK probes by the independent reviewer passed both builds. Re-run with `sh /private/tmp/voyd-independent.LKkCThUW/run-issues.sh` on this host. Durable cases added to the portable manifest for inferred callback requirements, nested inference, recursive calls, precisely scoped field loans and narrowed storage. `npx vitest run tests/conformance/src` passed 280 checks (139 × 2 plus two adapter checks). `npm run check` passed. Built distributions installed in a separate temporary project, including a Vite dev build and an actual Chrome run from tarballs.

Next is independent fresh-clone verification and removal of stale docs/configuration. Verify after all final code changes. Additional compiler work should focus on soundness under novel combinations, deployment isolation and cost. Workspace command wrappers at `scripts/testing/` use the source compiler or built artifacts explicitly. Check `npm run release:check -- --all` only in an isolated directory because it cleans builds. No publication.
