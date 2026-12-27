# Test ownership

Choose the owner by what would break. If another compiler must pass a case unchanged, put the observable behavior in [language conformance](conformance.md). A test that needs several public packages working together belongs in integration. Keep the rest next to the contract being tested.

| Location | Contract |
| --- | --- |
| `tests/conformance/acceptance/` | Native language examples and the Vitest harness that exercises them in both compiler modes. |
| `tests/conformance` | New source programs, diagnostic locations, return values, panics, ordered host requests and required Wasm behavior. |
| `packages/compiler/selfhost/__tests__` | Checked views, lowering, WasmGC storage, Wasm emission, source maps and continuation internals. Compile fixtures through the SDK. |
| `packages/sdk` | Public options, virtual sources, build results, caching, documentation, test reports and adapter discovery. |
| `packages/js-host`, `packages/package-adapter` and `packages/lib` | Host scheduling, value conversion, wire validation, adapter contracts and shared utilities. |
| `tests/integration` | Compiled calls through public runtime boundaries, typed host data, live web routes, VX hydration and the Reading Room application. |
| `apps/cli` | Command parsing and wiring, diagnostics, exit status, source execution and installed distributions. |
| Other products and libraries | Package-specific contracts, for example editor navigation, playground state, DOM reconciliation and native `*.test.voyd` library behavior. |
| `scripts` | Repository tooling, release validation and test orchestration. |
| `tests/performance` | Opt-in counters, timing comparisons and larger workloads. |

Keep each semantic assertion in one place. For example, a portable case checks which union arms are missing. A compiler unit may inspect the coverage algorithm's internal witness. An editor test can check that a reference leads to the right declaration. Reuse a compiled fixture across related entrypoints, especially when loading the standard library. Record the boundary and measured cost of a new slow test.

## Review the inventory

After adding, removing or moving a test file, run `npm run update:test-inventory`. Review the [ledger](test-inventory.json) and replace every `needs-review` with a disposition and a rationale naming the specific contract. Review rewritten files even when their paths stayed the same. The update preserves existing decisions by path and owner.

Compiler entries require a `reviewed` date. Use `compiler-local` for implementation-only checks. A `compiler-local-with-portable-signal` entry lists exact manifest case IDs in `portableCaseIds`. Use `compiler-local-portable-gap` for missing coverage or `compiler-local-with-portable-signal-and-gap` for partial coverage. Record the missing observation in `portableGap` and include IDs only for existing coverage.

Run `npm run check:test-inventory` to check the ledger and test boundaries. Its case counts are static estimates. Use the test runner for actual pass, skip and failure counts, including parameterized cases and both build modes.
