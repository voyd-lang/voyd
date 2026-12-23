# Voyd rewrite

Base `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f` on main, matching the historical audit. Initial status was clean except for the untracked `voyd-rewrite/` input directory. Work stays local on `drewy/voyd-rewrite`. The base holds the complete pre-rewrite suite and inventory.

## Baseline

- `npm ci --no-audit --no-fund` installed 974 locked packages. This host had only a bundled app Node which could not load native Rollup due to macOS library validation. Used standalone Node 24.11.1, npm 11.5.2. For JSPI use Node 26.15.1 here with `export PATH=/private/tmp/voyd-tools:$PATH`.
- `npx turbo run build --filter=@voyd-lang/cli...` passed all seven tasks. Both the built SDK and `node apps/cli/bin/vt.js --run example.voyd` returned 1.
- `npm run test:tooling` passed 36. `npx vitest run tests/conformance/src/syntax.test.ts tests/conformance/src/wasm.test.ts` passed 5. `npx vitest run voyd-rewrite/language.test.ts -t 'Fixture integrity'` passed 4, filtered 276.
- Verify original bytes with `shasum -a 256 -c docs/rewrite/inputs.sha256`.

## First source to Wasm path

The new parser reads 233 declarations and 86 tests in the original file. The linker resolves the source and bundled dependencies. `node apps/cli/bin/vt.js --run example.voyd` returned 42. The SDK compiled and validated a local plus conditional in both modes and returned 42. An invalid i32 argument pointed to false at 3:20 and the CLI exited 1. Compiler typecheck passed. Run `npm run bundle:sources` after std/web edits.

## Complete first acceptance run

- The fresh typed pipeline now handles the unmodified test pair end to end. With adapter override, prefix and measurement unset, `npx vitest run voyd-rewrite/language.test.ts` passed 277 and skipped the 3 opt-in budgets. `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'` passed all 3.
- `node apps/cli/bin/vt.js test voyd-rewrite/language.voyd` passed all 86 native tests in debug and with `--opt`. Replacing the first assertion in a temporary copy produced exit 1 and a caret at 13:3.
- The decision log and test migration map live alongside this file.

## Product cutover

The first complete root run passed 17 workspace tasks including 234 portable checks, 53 integration checks and 29 native library tests. Source and built CLI processes, dist bins, standalone and bundled language server, tooling and the complete frozen checks passed. Compiler codegen tests were a separate 12 passing lane, now included directly in compiler tests. Independent probes exposed generic declaration and default checking, mutable receiver replacement, custom generic keys, inferred union returns and control escaping from handlers. Regressions for those now pass. Real Reading Room on loopback, desktop and mobile Chrome completed hydration and typed events.

The source export condition is now `voyd-source`. Use `npm run example` or `node apps/cli/bin/vt.js --run example.voyd`.

## Independent review

All 53 focused public SDK probes by the independent reviewer passed both builds. Re-run with `sh /private/tmp/voyd-independent.LKkCThUW/run-issues.sh` on this host. Durable cases added to the portable manifest for inferred callback requirements, nested inference, recursive calls, precisely scoped field loans and narrowed storage. `npx vitest run tests/conformance/src` passed 280 checks (139 × 2 plus two adapter checks). `npm run check` passed. Built distributions installed in a separate temporary project, including a Vite dev build and an actual Chrome run from tarballs.

## Clean checkout and reference

A fresh local clone at b5ad68e6 passed all input hashes, npm ci (957 packages), check and `npm run release:check -- --all` including the clean build, uncached tests, VSIX and pack checks. Real Chrome 159 passed `npm run test:browser` against the production playground, Reading Room on desktop and touch, and VX. With `VOYD_BROWSER_TEST=1 npm run test:distributions`, the isolated installed packages passed SDK, CLI, TypeScript, Vite development and production checks. Extracted the reference examples into temporary modules, supplying missing context and omitting designated error lines. All 115 compiled per build mode. Executed 114 wrappers per mode, with the server example compile-only in that check. Ran all four new quick-reference programs.

Current work covers baseline timings, remaining language interactions and removing obsolete configuration. See [decisions](decisions.md) and [coverage](checklist.md). Re-run the whole protocol including a clean clone after final changes. No publishing.

## Second language and product review

Three independent small applications (fare card, booking and weather) passed 19 checks per build through the SDK. The standard decoder now flags the source call for a private field. A clean development server also passed real Chrome checks before any dist build. A local archive of the original revision supplied equivalent public SDK workloads for timing. The comparison exposed host round trips for loop counters. Non-escaping cells now use Wasm locals, bounded integral ranges can use native loops, and reachability drops unused bodies after validation. A million-iteration numeric loop went from about 227 ms to about 0.5 ms here.

The portable runner now passes 300 checks (149 × 2 plus adapter checks), including nested trait witnesses, static ownership of defaults through function values, fixed callback storage, generic constructor inference and growing recursive specializations. The parser rejects malformed groups, diagnoses incomplete edits and disambiguates generic and comparison operators. `npm run check` passes including the root config and example sources. Next run the complete root suite, finish the timing record, review remaining interactions and check the final distributions.

## Refinement and lifetime checks

The public comparison results and counter controls are in [values](values.md). Type checking now tracks whole-slot replacements through branches, guards and loops and checks a pending writable field again when a call or assignment starts. Generic union aliases preserve their type arguments in qualified members. The portable lane passed 320 checks. Task cancellation and owner cleanup passed 81 race orderings and 28 suspension scenarios per build. Installed and checkout starter checks passed, including a fresh adapter in an independent consuming project.

The scoped handler review exposed stale reads after a handler or default replaced a narrowed union. The compiler now checks those writes, including transitive requests, and preserves safe reads before the request. Next check argument-independent generic inference, callable values and product packaging before repeating the complete protocol.
