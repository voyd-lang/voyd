# Testing Voyd

Use Node 26 and npm 11. Run commands at the repository root. Start with `npm ci`. It installs the locked workspaces and generates the compiler's in-memory bundle from `packages/std/src` and `packages/web/src`. Use `npm run bundle:sources` to refresh that bundle before an isolated test after editing library source.

## Daily checks

| Command | What it exercises |
| --- | --- |
| `npm run check` | Workspace typechecking, ESLint and the reviewed test inventory |
| `npm test` | All deterministic workspace checks, root tooling, frozen suite, source and built CLI, packaged bin layout, standalone server and VS Code server protocol |
| `npm run test:uncached` | The same checks with forced workspace test execution |
| `npm run test:affected` | Turbo's affected workspace test graph plus the mandatory root and distribution checks |
| `npm run test:rewrite` | Only the original Vitest acceptance pair with the production SDK adapter |
| `npm run test:native` | Build the Rust Wasmtime host, run cross-host conformance, effects, HTTP, CLI and standalone image checks |
| `npm run test:adapters` | Generate and compile a provider, then run one Voyd test suite on Node and native with portable and linked implementations |
| `npm run test:portable` | Run production modules in Wasmtime with stack switching disabled, including native tests, executable conformance cases and an external adapter |
| `npm run test:codegen` | Backend unit cases, also included in compiler tests |
| `npm run build` | Build JavaScript, declarations, site and editor bundles |
| `npm run test:dist` | Rebuild CLI and editor dependencies and exercise both compiled products |
| `npm run test:distributions` | Install local npm archives into an isolated consumer and verify CLI, SDK and Vite resolution without a registry |
| `npm run test:browser` | Build and exercise the site, Reading Room and VX in desktop Chrome |

The [pull request workflow](../../.github/workflows/pr.yml) runs the deterministic gates. Tests use temporary directories and loopback servers. The browser lane needs Chrome installed, or set `VOYD_BROWSER` to a Chromium executable. Add `VOYD_BROWSER_TEST=1` to the distribution command to also run the packaged browser SDK in Chrome.

The [native target](../rewrite/native.md) has a separate CI lane. Install Rust 1.97 or newer with Cargo, rustfmt, Clippy and a linker. The first run downloads and compiles the locked crates. `npm run test:native` checks generated ABI and VX bindings, compiles portable programs with the SDK, runs Cargo tests and exercises CLI builds. It uses a temporary directory and loopback ports. The HTTP checks reuse the Node integration programs in `tests/integration/fixtures/web`. The final CI smoke command runs the mixed workload through the standalone image with explicit Rust account grants.

```sh
cargo fmt --manifest-path native/Cargo.toml --all --check
cargo clippy --manifest-path native/Cargo.toml --workspace --locked --all-targets -- -D warnings
npm run test:native
node apps/benchmarks/wasmtime/run.mjs native --quick --targets native
```

The adapter lane additionally needs Rust's `wasm32-unknown-unknown` target. The first command below installs the specific compiler used to reproduce the checked-in [Markdown provider](../../packages/markdown). The ordinary correctness lane uses its prebuilt component and JS bindings. The installed CLI test blocks runtime Jco generation and the installed browser test sends 72,000 bytes of Unicode text across the component boundary.

The independent [test fixture](../../tests/integration/fixtures/adapters) exercises generated bindings, portable fallback, a linked native provider, partial grants, versioned interfaces, multi-page byte slices, stale JS and incompatible WIT. It checks typed suspension, cancellation, overlapping invocations, clock and stream grants, custom conversion failure paths and distinguishes user `Result` values from provider failures. It also alternates two native AOT registries to check build cache isolation. The extra release builds run only in the opt-in adapter lane.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.99.1 npm run build:renderer -w @voyd-lang/markdown -- --check
RUSTUP_TOOLCHAIN=1.99.1 npm run test:adapters
VOYD_BROWSER_TEST=1 RUSTUP_TOOLCHAIN=1.99.1 npm run test:adapters
```

The portable lane uses a separate Python environment. Node compiles the programs and exits. Wasmtime runs the resulting files, checks import lists, drives the supported conformance operations and verifies one-shot request ownership. See [the ABI guide](../rewrite/abi.md) for the host protocol.

```sh
python3 -m venv /tmp/voyd-engine
/tmp/voyd-engine/bin/python -m pip install wasmtime==51.0.0
PATH="/tmp/voyd-engine/bin:$PATH" npm run test:portable
```

The acceptance suite has 277 default checks and three opt-in measurements. Its runner clears cumulative prefix, adapter and measurement overrides. Native discovery is exercised separately by the CLI tests against the original 86 declarations. They also run a deliberate assertion failure in a temporary copy.

## Focused checks

```sh
node apps/cli/bin/vt.js test voyd-rewrite/language.voyd --exact "Basics / a block gives its last value"
node apps/cli/bin/vt.js test packages/std/src --opt --fail-empty-tests
npx vitest run tests/conformance/src -t 'effects.open-subset'
npx vitest run tests/integration/src/application.test.ts
npm test --workspace @voyd-lang/compiler
```

[Ownership](ownership.md) explains which layer protects a given contract. [Conformance](conformance.md) covers the manifest, portable fixtures and adapters. Before adding a new source file, look for an existing suite that can share the same compilation or setup. Batch several public functions in a single fixture if their setup is the same. Reserve sweeps, large generated projects and timing comparisons for opt-in commands.

After adding or removing a test file, run `npm run update:test-inventory`. Review every pending entry in [the inventory](test-inventory.json), replace `needs-review` with the appropriate disposition and explain the protected boundary. Compiler-local reviews include the review date and representative portable case IDs when applicable. Run `npm run check:test-inventory`. The [migration record](../rewrite/test-migration.md) links the earlier audit to the current coverage.

## Measurements

```sh
npm run test:rewrite:measure
npm run test:perf
npm -w @voyd-lang/performance-tests run bench:editor
```

Read the [measurement guide](../../tests/performance/README.md) for counter scope, the non-tail control and repeated timing comparisons. The manual [measurement workflow](../../.github/workflows/measure.yml) stores machine-readable observations. Wall-clock time has no effect on acceptance.

For an affected-only dry run after a local branch rewrite, set `TURBO_SCM_BASE` to the base revision and `TURBO_SCM_HEAD` to `HEAD` and use `npx turbo run build test --affected --dry=json`. Inspect each task and its dependencies. Root acceptance and product checks always run through the test wrapper.
