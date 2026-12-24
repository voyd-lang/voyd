# Voyd rewrite

Base `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f` on main, matching the historical audit. Initial status was clean except for the untracked `voyd-rewrite/` input directory. Work stays local on `drewy/voyd-rewrite`. The base holds the complete pre-rewrite suite and inventory.

## Baseline

- `npm ci --no-audit --no-fund` installed 974 locked packages. This host had only a bundled app Node which could not load native Rollup due to macOS library validation. Used standalone Node 24.11.1, npm 11.5.2. Use Node 26.15.1 here with `export PATH="$HOME/.local/share/voyd/node-v26.15.1/bin:$PATH"`.
- `npx turbo run build --filter=@voyd-lang/cli...` passed all seven tasks. Both the built SDK and `node apps/cli/bin/vt.js --run example.voyd` returned 1.
- `npm run test:tooling` passed 36. `npx vitest run tests/conformance/src/syntax.test.ts tests/conformance/src/wasm.test.ts` passed 5. `npx vitest run voyd-rewrite/language.test.ts -t 'Fixture integrity'` passed 4, filtered 276.
- Verify original bytes with `shasum -a 256 -c docs/rewrite/inputs.sha256`.

## Runnable checkout

Use Node 26, npm 11 and the locked dependencies. Run `npm ci --include=optional`, `npm run build`, then `node apps/cli/bin/vt.js --run example.voyd` for 42 or `npm run example` for [Reading Room](application.md). Use `npm run bundle:sources` after changing the bundled libraries. See [decisions](decisions.md), [coverage](checklist.md), [test migration](test-migration.md) and [measurements](values.md).

## Release optimizer

Starting from `d70e4a0c`, `452f5c82` added the release compiler passes and optional scalar ABI. `256c9611` integrated the host, SDK and CLI. `bdf5db9f` added the paired measurements. Use `voyd serve server.voyd -o` or `optimize: true` in the SDK. A seven-round comparison in each order measured 98,394 and 101,749 requests/s, **99.0% and 101.7% of the original scalar prototype**. Both p95 medians were 0.153 ms. See [release performance](release-performance.md) for the profiles, limits, run data and verification.

The existing program uses ordinary typed routes. Typed WasmGC records, scalar replacement across private functions, primitive array storage, optional fusion and known-witness calls run only in release mode. Independent probes exposed an argument re-read at the host boundary and a pipelining order change on sockets with earlier asynchronous requests. Regression tests cover both fixes. The global `voyd` and `vt` commands on Bunny were reinstalled with Node 26 pinned and checked from outside the checkout.

## Mixed HTTP optimization

Starting from `0c544d3a`, the compiler, runtime and SDK gained prepared resumable callbacks, typed JSON array inputs, shared request cancellation and cheaper effect dispatch. On Bunny, `d5fe8f34` reached 92.8% and 92.3% of idiomatic JavaScript throughput in the two orders without modifying either application. See the [mixed workload results](mixed-performance.md) for latency, allocations, artifact sizes, verification and limits.

## Installation and application workloads

Started from clean `563c8d04`. After `npm ci`, use `npm run install:global` to build and install a self-contained npm distribution with both CLI commands. Verified the installed commands outside the repository, including a POSIX installation pinned to Node 26 with no Node on PATH. The [Binaryen stress probe](../../tests/performance/README.md) validated and resumed ten modules after eight compiler heap resizes.

Run `npm run bench -- --quick` to check [all six implementations](../../apps/benchmarks/README.md), then `npm run bench` for measured samples. At `f4dad32b` both execution orders passed with identical RGB bytes. See [measurements](../../apps/benchmarks/README.md#measured-example) for the latest comparison. A fresh archive passed `npm ci`, the global install, execution after moving the checkout, and removal of the temporary install. The main checkout passed `npm run check`, `npm test`, `npm run test:rewrite:measure` and `npm run test:distributions`.

## Portable runtime follow-up

The portable runtime work began on a clean checkout of the completed rewrite at `b80d9d3e`. The [embedding contract](abi.md) now uses `voyd.2`. Ordinary functions keep native signatures. The module owns data, dispatch, handlers and suspended computations. A host grants services, schedules tasks and consumes requests once.

- `9ba4fb8d` fixed the remaining operation set for partial handlers and inherited task callbacks. `e0de5eec` moved execution and storage to WasmGC. `75a116e8` added the independent Wasmtime lane.
- `7a60bd19` reduced the runtime required by scalar programs and fixed unbounded recursion through trait witnesses and closures. At one million tail calls, direct calls, trait dispatch and closure cycles each peak at one live frame in both modes.
- `9ad3dc61` shares the native adapter fixture with integration. `a2675018` keeps private functions off the wire while preserving source-mapped caller frames. `c516a343` separates [request ownership from the continuation backend](../architecture/codegen-semantics-boundary.md). `96c0a1f6` separates guarded storage from activation layout. Wasmtime passes 263 checks per mode, plus adapter retries and concurrent request cleanup with stack switching and exceptions disabled.
- An independent stress probe found an ownership cycle after a non-tail resume. Consuming a token now clears its references immediately. Repeated runs with 32,768 nested clauses plateaued in memory. User-created cycles through `Ref` need a tracing collector or a bounded store lifetime on the native engine tested.

A fresh clone at `96c0a1f6` passed `npm ci`, `npm run check`, `npm run build`, `npm test` and `npm run release:check -- --all`. All 1,236 deterministic checks passed. The three opt-in budgets passed separately, as did 15 performance cases and all 86 native tests in each mode. The Chrome, Deno, VS Code and installed-package checks passed. Both affected graphs include all 12 builds and 17 workspace tests. The [verification guide](verification.md) records the clean-clone commands, counted lanes and remaining tradeoffs.

## Prior rewrite milestones

- The first Wasm path returned 42 through the SDK and CLI. An invalid sibling gave a located error at 3:20 and status 1. The new compiler now serves every product. The pre-rewrite code and tests live in Git.
- With no adapter override or filters, `npx vitest run voyd-rewrite/language.test.ts` passed 277 and skipped 3 opt-in budgets. `VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'` passed all 3. `node apps/cli/bin/vt.js test voyd-rewrite/language.voyd` passed 86 in each build. A deliberate failure in a temporary copy pointed to 13:3 and exited 1.
- A clean clone at bd2e4dcd passed input hashes, npm ci, check and `npm run release:check -- --all` with 12 uncached builds and all 17 uncached workspace test tasks. The deterministic suite passed 1,186 with the three budgets skipped. All three passed separately. Browser consumers, installed archives and the VSIX passed. Both affected lanes passed against the audited base.
- A sibling callback field can be called while a different field is on loan. Translated requests can reach released storage after resumption. The combined compiler, runtime, language server, portable and frozen run passed 982 checks with the three budgets disabled. This includes 265 portable cases in two modes plus two adapter checks.
- Independent SDK reviews compiled 115 contextualized guide examples and ran 114 in each mode, leaving the listener example compile-only there. Loopback tests cover serving. Separate checks included 53 new language programs, three more applications, 496 numeric, 514 inference and 152 storage observations.
- Checked 41 independent trait programs in each mode. A bounded comparison of unordered union matching against exhaustive search agreed on all 280 outcomes, error messages and ranges. Direct and bound tuples, partial constraints, ambiguous overloads and static method values were exercised through 16 alternatives.
- Replayed 81 host response orderings, 28 suspension scenarios and 15 task capture programs per mode. A broader storage review passed 758 observations across the builds. The SDK accepted 12 loan programs and rejected 26 conflicts per mode. Another 43 cases per mode checked call timing through defaults, closures, inner handlers and conditional resumption.
- The language server passed 35 tests. A replay of 8,456 editing states found no analyzer exceptions or invalid ranges. Source and distribution passed 192 completion probes each. VS Code 1.151.1 ran the installed VSIX in Restricted Mode and a trusted workspace. Node, Deno and CLI `--debug` recovered original Voyd source locations.
- Public SDK timings against the base led to typed Wasm locals, direct scalar imports and bounded integral loops. The million-iteration loop improved from about 227 ms in the first rewrite to about 0.5 ms. [Storage measurements](values.md) and [editor timings](editor.md) explain methodology and limits.
- Live Reading Room and web tests passed 7 checks. Five other request fixtures agreed across both modes on 64 HTTP observations and 10 OpenAPI reads. All three generated starters installed, checked, tested and built valid Wasm outside the repository. Chrome 159 passed the server starter, Vite dev and preview, plus desktop and touch Reading Room in debug and release without console errors.

## Handoff

See [verification and reproduction](verification.md) for counts, commands, measurements and remaining limitations. No release, push or deployment.
