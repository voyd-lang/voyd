# Language conformance

The acceptance suite pairs [native examples](../../tests/conformance/acceptance/language.voyd) with a [Vitest harness](../../tests/conformance/acceptance/language.test.ts). Add independent checks to the [portable manifest](../../tests/conformance/manifest.json). The [coverage checklist](language-coverage.md) links reference sections to cases. [Ownership](ownership.md) covers the distinction between portable tests, package units and integration.

## Run from the repository root

```sh
npm run test:acceptance
npm run --workspace @voyd-lang/conformance-tests test
npx vitest run tests/conformance/src/conformance.test.ts -t 'runtime.unions.named-family'
node apps/cli/bin/vt.js test tests/conformance/acceptance/language.voyd
node apps/cli/bin/vt.js test tests/conformance/acceptance/language.voyd --opt
npm run test:acceptance:measure
```

The harness builds an exported entry for each native body and includes separate rejection, panic, host and package fixtures. The two CLI commands exercise native test discovery. The measurement command runs the opt-in frame and dictionary budgets. The [acceptance runner](../../scripts/testing/acceptance.mjs) selects the repository adapter and clears any prefix filter.

The workspace test command targets `src`. The root `npm test` wrapper runs the acceptance suite once, separately, from the repository root. When language behavior changes, update the affected examples and expectations together.

## Add a portable case

1. Put the program or module tree under `tests/conformance/cases`. Reuse a coherent positive fixture by adding an exported zero-argument function. Give each rejection its own program so one error cannot hide another.
2. Add the suite or case to the [v2 manifest](../../tests/conformance/manifest.json). A suite has a stable dotted `id`, a relative `entry` under `cases/`, `modes` and `cases`. Each case ID starts with its suite ID and a dot. Include a descriptive `title`. Use both `debug` and `optimized`. The [runner](../../tests/conformance/src/run-conformance.ts) compiles once per suite and mode.
3. Pick an expectation from the [manifest types](../../tests/conformance/src/manifest.ts). Reference the new ID in the checklist and any related compiler inventory entry.

| `expect.kind` | Observable requirement |
| --- | --- |
| `equals` | Run `entryName` and compare its returned `value`. |
| `panic` | Run `entryName` and require a `VoydPanic` containing the lowercase `reason`. Raw Wasm traps and host failures remain distinct. |
| `cancelled` | Require cooperative cancellation after all finalizers finish. Both failure kinds compare `suppressed` in order, defaulting to an empty list. |
| `diagnostic` | Require rejection with the specified `code` and a span overlapping a unique `at` fragment. Set `file` for a sibling module, `exact` for a precise range, `mentions` for identifying text and `single` to require exactly one match. The runner compares diagnostics across modes. |
| `wasm` | Inspect the compiled module for required `functions`, optional `forbiddenFunctions`, forbidden export kinds and forbidden import modules. |

A runnable case may supply `host.effects` keyed by operation label. Each response specifies `resume` or `end` and an optional value. Set `cancelAt` to the one-based interaction number to cancel the run during that wait. The runner compares the complete ordered `interactions` trace, including arguments. It expects no requests when the trace is omitted. Use [integration tests](../../tests/integration/src) for live scheduling, cancellation, lifecycle and external adapters.

## Use another compiler

The default [adapter](../../tests/conformance/src/current-compiler-adapter.ts) uses the public SDK. A JavaScript module can export `createConformanceCompilerAdapter()` implementing the [adapter contract](../../tests/conformance/src/compiler-adapter.ts). Diagnostic offsets are UTF-16 positions in the original source. The optional `measure` hook supplies real instrumentation. Keep implementation objects and internal imports outside the portable suite.

```sh
export VOYD_CONFORMANCE_ADAPTER=/absolute/path/to/adapter.js
npm run --workspace @voyd-lang/conformance-tests test
npx vitest run tests/conformance/acceptance/language.test.ts
unset VOYD_CONFORMANCE_ADAPTER
```
