# Voyd bootstrap seed

Voyd's compiler is written in Voyd, so a fresh checkout needs a working
compiler to build the current sources. This directory contains that first
compiler and its matching runtime files. The [bootstrap](../IMPLEMENTATION.md#reproduce-the-compiler)
uses them to build stage 1, then verifies that the new compiler can reproduce itself.

[The lock](current.json) selects a versioned directory and the SHA-256 of its `build.json`. Each manifest names the compiler, ordinary runtime and instrumented runtime by SHA-256. Keep the three Wasm files together with the manifest. These hashes detect mixed inputs. The source of trust is the reviewed repository revision.

## Provenance of v4

The [v4 manifest](v4/build.json) records the bridge revision
`aa99431b2c842c9c39ec61f1b78b0c7de5115f09`. It builds the expanded
standard library and bundled VX package with v3, before the compiler
uses the new rune, ordering and numeric APIs. It uses runtime object
format 4. With Node 26.15.1 and npm 11.21.3, run `npm ci`,
`npm run bootstrap:selfhost` and
`node --conditions=voyd-source --import tsx scripts/selfhost/candidate.mjs v4`
at that revision. Compare all four files in `build/selfhost/candidate-v4`
with this pin. Bootstrap probes cover byte positions, checked scalar
encoding, byte ordering, number parsing and IEEE 754 bits on both runtimes.

## Provenance of v3

The [v3 manifest](v3/build.json) records revision
`789ba987acfb50ba66781c440e249074c06c891c`, before bundled modules
started using library-defined attributes. With Node 26.15.1 and npm 11.21.3,
run `npm ci`, `npm run bootstrap:selfhost` and
`node --conditions=voyd-source --import tsx scripts/selfhost/candidate.mjs v3`
at that revision. Compare all four files in `build/selfhost/candidate-v3`.
The bootstrap checks a required variant attribute and a generated
method that reads its value with both runtime objects.

## Provenance of v2

The [v2 manifest](v2/build.json) records the bridge revision
`fc0224aa9c81736f95c366f6d2780649319bbcbc`. It adds declarative implementation
templates using only v1 syntax. To reproduce it, check out that revision
with Node 26.15.1 and npm 11.21.3, run `npm ci` and `npm run bootstrap:selfhost`,
then `node --conditions=voyd-source --import tsx scripts/selfhost/candidate.mjs v2`.
Compare the four files in `build/selfhost/candidate-v2` with this pin. The
new feature probe runs on both runtime objects before translating any
bundled sources that use the new syntax.

## Provenance of v1

The [v1 manifest](v1/build.json) comes from commit `44dcd750616b718ce7571f145780058347e33510`, the last revision using the TypeScript bridge. At that revision the compiler, runtime builder and libraries still use the previous language subset. It implements numeric wrapper and union layouts, unsigned operations and suspension in cleanup. No intermediate binary was required.

The original build used Node 26.15.1, npm 11.5.2 and the committed lockfile. The expected host section is `voyd.2` and the private runtime object version is 2. In a separate clean checkout of that revision run `npm ci`, then `npm run bootstrap:selfhost`. Compare `build/selfhost/stage3.wasm` with `v1/compiler.wasm` and both runtime files with their namesakes in `v1/`. Only this historical reproduction uses the TypeScript compiler. The manifest also fingerprints the sorted compiler request, runtime builder request and bundled sources. Use the original revision's [virtual source paths](../../../scripts/selfhost/driver.mjs) when reproducing those digests.

## Verify from a clean checkout

Run with Node 26 and npm 11 at the repository root.

```sh
npm ci
npm run bootstrap:selfhost
npm run build
cmp build/selfhost/stage3.wasm packages/sdk/dist/selfhost/compiler.wasm
cmp build/selfhost/runtime.wasm packages/sdk/dist/selfhost/runtime.wasm
cmp build/selfhost/runtime-instrumented.wasm packages/sdk/dist/selfhost/runtime-instrumented.wasm
npm run test:selfhost
npm run test:distributions
```

The [driver](../../../scripts/selfhost/bootstrap.mjs) checks the whole input set before executing it. It tests the layouts, unsigned arithmetic and bit operations, and an asynchronous cleanup that must run exactly once. Both runtime variants run the probes. It also parses compiler, runtime and bundled std, VX and web sources, including files that the two entries do not reach.

The seed compiles the current compiler and the runtime builder against its own ordinary runtime. The builder assembles new objects with the checkout's libraries. The new compiler builds itself twice with the new runtime. Stages 2 and 3 must match. Stage 3 rebuilds the builder and reproduces both objects exactly. The driver checks imports, exports, the embedded library and the feature probes before replacing published files. The distribution suite rebuilds the installed compiler from the SDK's packaged virtual sources with the compiler import guard active.

## Promote a compatible compiler

1. Implement new features using the pinned subset. Keep the compiler, runtime builder and library sources compatible. Commit that bridge revision. Use a clean checkout so the recorded origin identifies the exact inputs.
2. Add isolated probes to [the seed checks](../../../scripts/selfhost/seed.mjs) for the feature before adopting it. When the old compiler cannot run the new probe, check it on the candidate first. Keep support for reading the older runtime format through this step. If necessary, promote an intermediate version before changing the format again.
3. Run the verification above, then prepare the candidate in a fresh directory. The following example uses the next free version `v5`.

```sh
node --conditions=voyd-source --import tsx scripts/selfhost/candidate.mjs v5
npm run bootstrap:selfhost -- --from build/selfhost/candidate-v5/compiler.wasm --out build/verify-v5
cmp build/selfhost/candidate-v5/compiler.wasm build/verify-v5/stage3.wasm
cmp build/selfhost/candidate-v5/runtime.wasm build/verify-v5/runtime.wasm
cmp build/selfhost/candidate-v5/runtime-instrumented.wasm build/verify-v5/runtime-instrumented.wasm
```

4. After successful verification, copy the candidate directory to a new `packages/compiler/seed/v5/`. Set `version` and the printed `manifestHash` in `current.json`. Keep the previous directory. Re-run the clean checkout checks with the new lock, including the probes on the new seed.
5. Commit the pin separately. Only then adopt new syntax or APIs in compiler, builder or bundled sources. The PR workflow repeats the cold build before building the SDK.

## Recovery

On a mismatch restore the lock and the complete matching seed directory from a known good revision. Do not change a hash to accept an unexplained binary. To diagnose an interrupted local build, use a new output directory with `npm run bootstrap:selfhost -- --out build/recovery`. A trusted previous build can also be selected with `--from path/to/stage3.wasm` if its `build.json` and both runtimes are present.

When the previous seed cannot read newer sources, return to the compatible bridge revision in a separate checkout. Regenerate and verify the intermediate seed there before retrying the newer revision. A change to the host ABI or private runtime format needs a bridge that still understands the prior inputs.
