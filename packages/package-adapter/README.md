# `@voyd-lang/package-adapter`

This package defines the JavaScript side of a versioned Voyd interface.
For example, `src/pkg.voyd` can declare a formatting function.

```voyd
@external(id: "example:text/format@1")
pub fn format(text: String) -> String
```

Generate the typed `defineAdapter` helper, Rust trait, data codecs, WIT and
contract from the package entry. Use `--check` in CI to detect stale files.

```bash
voyd generate adapter ./src --out ./generated
```

```ts
import { defineAdapter } from "./generated/voyd-adapter.js";

export default defineAdapter({
  "example:text/format@1": {
    format(value) {
      return value.trim();
    },
  },
});
```

The lower-level `defineVoydPackageAdapter(contract, implementation)` API checks
the ABI version, interface fingerprints and the exact set of implementations.
It returns a deeply frozen descriptor. A descriptor only becomes available to
a Voyd program when the host passes it to a run.

Each function declares `capabilities`, the list of host capability IDs required
by its effect row. Use `[]` for a pure function. The fingerprint includes the
sorted IDs, so changing a requirement changes the contract even when the
parameter types, result type and asynchronous behavior stay the same.

Use `restrictVoydPackageAdapter(adapter, interfaceIds)` when a single adapter
module provides more interfaces than a program may call. For effectful calls
the host must grant each declared capability as well. Adapter modules are
trusted JavaScript with the permissions of the host process.

For a pure provider, one import-free Wasm module can serve Node, browsers
and native applications. The generator includes a Wasm transport for Rust
providers with only synchronous methods. Set `voyd.adapter.portable` to a
package-relative path such as `./provider.wasm`. Use `voyd.adapter.native`
for an optional Rust implementation such as `./Cargo.toml`.

To embed a portable module directly in a JavaScript host, call
`createPortableVoydPackageAdapter(bytes)` and pass the descriptor in
`adapters`. The function accepts a `Uint8Array` or a compiled
`WebAssembly.Module`. Use `readPortableVoydPackageAdapterContract(bytes)` to
check the declared functions and required exports without instantiating it.

The [adapter boundary](https://github.com/voyd-lang/voyd/blob/main/docs/architecture/external-package-adapters.md)
describes provider metadata, schema conversion and Node and browser setup.
