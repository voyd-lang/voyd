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
voyd generate adapter ./src
```

```ts
import { defineAdapter } from "../generated/voyd-adapter.js";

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

One import-free WebAssembly component can serve Node,
browsers and native applications. Generate the WIT world and Rust bindings,
compile the library for `wasm32-unknown-unknown` and package it with the CLI.

```sh
voyd build adapter host/native/target/wasm32-unknown-unknown/release/text_provider.wasm --out provider.wasm
voyd generate adapter ./src --check --portable provider.wasm
```

Ship both outputs. Set `voyd.adapter.portable` to `./provider.wasm` and
`voyd.adapter.bindings` to `./provider.wasm.mjs`. Node and static browser
registries reuse those prebuilt bindings. The authoring check compares
the declared files with the generated world and binding source. Only
point this option at trusted JS. Omitting `bindings` requests local
generation from the component. Use
`voyd.adapter.native` for an optional direct Rust implementation such as
`./host/native/Cargo.toml`.

The CLI writes bindings to `host/generated` by default. Place the TypeScript
provider in `host/node/adapter.ts` and Rust in `host/native/src/lib.rs`.
An effectful portable provider implements the generated Rust `async fn` and
awaits helpers in `bindings::host`. Each helper requests an explicitly named
Voyd operation from the current run. Grant the interface, each capability
in its effect row and the actual handler. The generated step and reply
types keep the prebuilt Jco path independent of JSPI.

The low-level JS factory takes the component bytes and generated bindings.
Keep the two outputs together. A Node host can embed them as follows.

```js
import { readFileSync } from "node:fs";
import { createPortableVoydPackageAdapter } from "@voyd-lang/package-adapter";
import * as bindings from "./provider.wasm.mjs";

const bytes = readFileSync(new URL("./provider.wasm", import.meta.url));
export default createPortableVoydPackageAdapter(bytes, bindings);
```

Pass the adapter to the SDK run. A browser can load the bytes with `fetch`,
or use a static registry from `voyd generate registry`.
`readPortableVoydPackageAdapterContract(bytes)` checks the embedded
descriptor without instantiating it. Use the CLI to verify the WIT world,
generated files and component together. Rebuild providers that used the
previous core-only transport.

The [adapter boundary](https://github.com/voyd-lang/voyd/blob/main/docs/architecture/external-package-adapters.md)
describes provider metadata, schema conversion and Node and browser setup.
