# External package adapters

A Voyd package declares external functions by interface ID and major version.
The declaration has a signature and no body.

```voyd
@external(id: "example:text/format@1")
pub fn format(text: String) -> String
```

The identity of this call is the pair `example:text/format@1` and `format`.
Changing the provider's npm name has no effect on that identity. Use
`namespace:package/interface@major` IDs for WIT generation. Effectful
declarations must include their required capabilities in the signature.

## Contract generation

Run `voyd generate adapter ./src --out ./generated` against the Voyd package
entry. The CLI compiles it through the public SDK, collects external calls and
writes the JSON contract, TypeScript declarations and adapter helper, and WIT
interfaces. The compiled artifact carries call sites and type metadata in its
`voyd.2` custom section. The JS host derives the same function contracts from
that metadata at execution time. This section version is independent of
the external adapter contract version.

A declaration with an empty capability row uses the synchronous
`voyd.external(site, args)` import. A declaration with required capabilities
produces a one-shot request. Its site supplies the interface and operation
identity and the complete capability list. See the [embedding contract](../rewrite/abi.md).

A function's contract specifies its name, interface, synchronous or asynchronous
execution, sorted required capability IDs, parameter schemas in source order
and result schema. The `capabilities` field contains an empty list for a pure
function. Reordering a row or the caller's grants leaves the contract unchanged.
Changing any capability ID changes the interface fingerprint. The host checks
the function contract and verifies every required grant before invoking a
provider, even when the caller grants additional capabilities.

Each interface has a fingerprint computed over its declared functions. This detects
inconsistent generated metadata. It cannot prove package authenticity or
compatibility with methods absent from the compiled artifact. The host checks
each invoked function's complete schema against the provider.

Schema fields and union variants retain declaration order. Object key insertion
order and locale do not affect fingerprints. External values use the same DTO
conversion as host entry points. JavaScript receives `i64` as `bigint`, bytes
as `Uint8Array`, and named union cases as records with a `$variant`
discriminator. Custom DTOs use their representation. External schemas support
arrays, records and unions of data values. Use a named record for tuples and
indexed records for recursive structures. External calls cannot pass mutable
storage, raw Wasm references or task handles.

## Providing an implementation

An adapter module default-exports a descriptor built by the generated helper.

```ts
import { defineAdapter } from "./generated/voyd-adapter.js";

export default defineAdapter({
  "example:text/format@1": {
    format(text) {
      return text.trim();
    },
  },
});
```

The helper uses `defineVoydPackageAdapter` from `@voyd-lang/package-adapter`.
It validates ABI version 1, the fingerprint for every declared interface and
the exact set of implementations. It returns an immutable descriptor without
registering it globally. Each call receives a host-owned `this.signal` for
cooperative cancellation. A synchronous implementation must return a value
directly. An effectful implementation may return a value or promise.
Represent recoverable failures with Voyd result values. A thrown exception
fails the invocation.

To make a package discoverable, publish the adapter subpath and Voyd entry.
For example, its `package.json` can include the following fields.

```json
{
  "name": "@example/text",
  "type": "module",
  "exports": {
    "./adapter": "./dist/adapter.js"
  },
  "voyd": {
    "source": "./src/pkg.voyd",
    "adapter": {
      "abi": 1,
      "interfaces": ["example:text/format@1"],
      "node": "./adapter",
      "browser": "./adapter"
    }
  }
}
```

When a consumer imports `pkg::text` from this custom npm scope, include
`"voyd": { "packageDirectories": ["./node_modules/@example"] }` in the
consumer's `package.json`. For an entry under `src`, a one-off CLI invocation
can use `--pkg-dir ../node_modules/@example` instead. This selects the source
directory during compilation. Execution still needs a separate adapter grant.

## Grants and provider selection

Compilation loads Voyd source only. Execution requires a provider chosen by
the embedding host. This Node example limits imports to a host-approved
interface required by the compiled module.

```js
import { createSdk, loadVoydPackageAdapters } from "@voyd-lang/sdk";

const result = await createSdk().compile({ entryPath: "./src/main.voyd" });
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const adapters = await loadVoydPackageAdapters({
  startDir: process.cwd(),
  interfaceIds: ["example:text/format@1"],
  wasm: result.wasm,
});
await result.run({ entryName: "main", adapters });
```

The Node loader checks installed package manifests from the starting directory
outward. The nearest installation of each package shadows outer installations.
Missing or conflicting providers are errors. The module entry must resolve
inside its provider's package. Granting one interface filters both the
implementation table and the contract, even when the provider exposes several
interfaces. Omitting `wasm` loads every explicitly named interface.

The CLI uses `--allow-adapter <id>` for a provider. For effectful externals,
the host must additionally grant each required capability through
`capabilities` or `--allow-capability <id>`. Web applications have separate
startup and request grants. A missing adapter or capability blocks the call
before the implementation runs.

For a browser, `voyd generate registry ./src --out ./generated/registry.ts`
reads provider metadata and emits static imports restricted to the program's
interfaces. Review those imports before bundling. Importing a registry loads
the selected JavaScript modules. The host must pass the adapters to the run.

An adapter runs with the permissions of the JavaScript process. A grant
controls which Voyd calls reach it. It cannot constrain side effects in
provider code or prevent that code from retaining data between invocations.
Use trusted providers, restrict worker or process permissions and enforce
resource limits outside the run when executing untrusted programs.
