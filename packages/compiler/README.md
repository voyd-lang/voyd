# The Voyd compiler

The [compiler](selfhost/src/compiler.voyd), [editor analyzer](selfhost/src/analysis.voyd)
and [runtime builder](selfhost/src/runtime/builder.voyd) are Voyd programs.
Use Node 26 and npm 11 at the repository root. `npm ci` followed by
`npm run build` builds the toolchain from the [pinned seed](selfhost/seed/README.md).
For the three-stage build, independent Wasmtime check and incremental
compiler design, see [reproducing the compiler](selfhost/README.md).

## Migrating compiler clients

Install [`@voyd-lang/sdk`](../sdk/README.md). The `@voyd-lang/compiler`
package, including its `*.js` subpaths, is retired. This workspace is
private and contains the compiler sources and [code generation tests](selfhost/__tests__).
The CLI, browser playground and language server use the SDK.

| Former API | Replacement |
| --- | --- |
| `compile` from the package root or `pipeline.js` | `await createSdk().compile(options)` or `await compile(options)` from `@voyd-lang/sdk/compiler`. Keep a single SDK for repeated builds. |
| `analyze`, `parse` and `bundledSources` from `analysis.js` | Use `@voyd-lang/sdk/analysis` for synchronous Node queries. Use `createAnalysisSession()` to share state between edits. |
| `api.js`, `source.js` and parser types | Import build types from `@voyd-lang/sdk` and editor types and `ParseError` from `@voyd-lang/sdk/analysis`. Syntax and checked views follow the [Voyd schema](../sdk/src/selfhost/types.ts). |
| `analysis.view` | `(await sdk.analyze(options)).view` returns the checked program. `await sdk.check(options)` gives a smaller summary. Neither emits a program. |
| `optimize: true, optimizeWasm: false` | `optimizationLevel: "voyd"`. Choose `"release"` for SDK Binaryen optimization and `"none"` for unoptimized code. |
| `--compiler bootstrap` | Omit the option for the default compiler. Pass `--compiler build/selfhost/stage3.wasm` to select a verified local build with matching runtime files. |

Backend internals such as `codegen/index.js` have no standalone package
API. Pass source to the SDK. It handles loading, compilation, data conversion,
host grants and execution. See [SDK migration](../sdk/README.md#migrating-tools) for browser
clients, bindings and documentation generation.

```js
import { createSdk } from "@voyd-lang/sdk";
import { analyze } from "@voyd-lang/sdk/analysis";

const input = {
  entryPath: "/src/main.voyd",
  source: "pub fn main() -> i32 = 42",
};
const editor = analyze(input);
const local = editor.definitions.filter((d) => d.span.file === input.entryPath);
console.log(editor.diagnostics, local);
const sdk = createSdk();
const result = await sdk.compile(input);
if (result.success) console.log(await result.run({ entryName: "main" }));
```

Diagnostics and navigation use half-open UTF-16 offsets in the original file.
For [member visibility](../reference/docs/language.md#visibility-and-exports),
use `exported` in `editor.definitions`. It includes visibility inherited from
the owning type. See the [checked program boundary](../../docs/architecture/codegen-semantics-boundary.md)
for the data passed to code generation.

## Inspect a program

Run `node apps/cli/bin/vt.js inspect example.voyd --ast` at the repository
root. Use `--ir` for the checked program, `--abi` for the
[host contract](../../docs/architecture/wasm-abi.md) and `--wat --opt` for optimized
instructions. The [typing](../../docs/architecture/decisions/typing.md) and
[effect](../../docs/architecture/decisions/effects.md) decisions explain how
the compiler selects calls and checks requirements.
