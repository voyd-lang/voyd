# Compiler entry points

Use [the SDK](../sdk/README.md) to compile, run, test or serve an application. The SDK manages disk or in-memory module loading, program lifetimes, data conversion and grants. The CLI and browser playground both use the SDK.

The CLI uses the [compiler written in Voyd](selfhost/README.md). Its Wasm entry points are available through [the self-hosted SDK](../sdk/README.md#self-hosted-compiler). This package also provides the TypeScript compiler used to seed the first stage and support editor analysis.

For tooling, [the compiler API](src/api.ts) separates analysis from emission. Import `parse` and `analyze` from `@voyd-lang/compiler/analysis.js` in clients that need no backend. Import `compile` from `@voyd-lang/compiler` to produce the module. The caller supplies an entry path and source text or a file reader. Missing files return `undefined`. Paths use forward slashes. `resolvePackage` maps a package name to its source directory. Trusted library text comes only from the compiler's own bundle.

```js
import { analyze } from "@voyd-lang/compiler/analysis.js";
const analysis = analyze({
  entryPath: "/src/main.voyd",
  source: "pub fn main() -> i32 = 42",
});
console.log(analysis.diagnostics, analysis.definitions);
```

Diagnostics and navigation refer to half-open UTF-16 source offsets. The parse cache keys each file by path and exact source. Every request relinks dependencies and rechecks signatures, access, effects and bodies. [The backend contract](../../docs/architecture/codegen-semantics-boundary.md) describes what crosses from that check to Binaryen.

For [member visibility](../reference/docs/language.md#visibility-and-exports), use `exported` on the field or method in `analysis.definitions`. It includes the visibility inherited from the owning type. A parsed `impl` method records only explicit modifiers because the type can be declared in another file. Use `analysis.exports` for the names each module exports.

Use `node --conditions=voyd-source --import tsx` to resolve local TypeScript sources while working on this repository. Published consumers use the ordinary package exports, including when a bundler enables its development condition.

## Inspect a program

From the repository root, run `node apps/cli/bin/vt.js inspect example.voyd --ast` for the parsed source. Use `--ir` for the checked program, `--abi` for the [host contract](../../docs/architecture/wasm-abi.md) and `--wat --opt` for optimized instructions.

The compiler reports the first blocking diagnostic from an analysis. Source offsets belong to the original file, including when a dependency fails. See [type checking and call resolution](../../docs/architecture/decisions/typing.md) and [effect inference](../../docs/architecture/decisions/effects.md) for the rules behind the checked program.
