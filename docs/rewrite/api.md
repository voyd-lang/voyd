# Compiler entry points

Use [the SDK](../../packages/sdk/README.md) to compile, run, test or serve an application. The SDK manages disk or in-memory module loading, program lifetimes, data conversion and grants. The CLI and browser playground both use the SDK.

For tooling, [the compiler API](../../packages/compiler/src/api.ts) separates analysis from emission. Import `parse` and `analyze` from `@voyd-lang/compiler/analysis.js` in clients that need no backend. Import `compile` from `@voyd-lang/compiler` to produce the module. The caller supplies an entry path and source text or a file reader. Missing files return `undefined`. Paths use forward slashes. `resolvePackage` maps a package name to its source directory. Trusted library text comes only from the compiler's own bundle.

```js
import { analyze } from "@voyd-lang/compiler/analysis.js";
const analysis = analyze({
  entryPath: "/src/main.voyd",
  source: "pub fn main() -> i32 = 42",
});
console.log(analysis.diagnostics, analysis.definitions);
```

Diagnostics and navigation refer to half-open UTF-16 source offsets. The parse cache keys each file by path and exact source. Every request relinks dependencies and rechecks signatures, access, effects and bodies. [The backend contract](../architecture/codegen-semantics-boundary.md) describes what crosses from that check to Binaryen.

Use `node --conditions=voyd-source --import tsx` to resolve local TypeScript sources while working on this repository. Published consumers use the ordinary package exports, including when a bundler enables its development condition.
