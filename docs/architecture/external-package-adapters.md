# External package adapters

Use ordinary Voyd when the package can express its work with existing language features and capabilities. The same source then runs on every host that supplies those capabilities. An `@external` declaration lets the package delegate a specific operation to another implementation.

| Package needs | Author supplies | Runs on |
| --- | --- | --- |
| A pure computation in an existing library | One import-free Wasm module | Node, browsers and native |
| A native library or OS service | A Rust crate implementing a generated trait | Native |
| An npm package or browser API | A JavaScript module implementing a generated interface | Node or browser |
| Platform-specific I/O on both hosts | A common Voyd API and one provider per platform | Each supported host |

The declaration, imports, types and grants stay the same for the consumer. [Markdown](../../packages/markdown) uses one portable renderer on all three hosts and keeps a small wrapper for its existing JavaScript exports.

## Using a provider

Install `@voyd-lang/markdown` in a project and save this as `main.voyd`.

```voyd
use pkg::markdown::{ StaticHtml, to_static }

pub fn main() -> StaticHtml
  to_static("# Hello")
```

```sh
voyd --run main.voyd --allow-adapter voyd:markdown/renderer@2
voyd --run main.voyd --runtime native --allow-adapter voyd:markdown/renderer@2

voyd build main.voyd -o --target native --aot --include-adapter voyd:markdown/renderer@2
./build/main --allow-adapter voyd:markdown/renderer@2
```

`--include-adapter` selects what may be linked into an executable. `--allow-adapter` authorizes calls from one invocation. Repeat each flag for additional interfaces. A portable application built with `--target wasm` keeps its external requirements and receives providers from the host running it.

Effectful methods also require `--allow-capability <id>` for each required capability. HTTP handlers use `--request-adapter` and `--request-capability` independently of startup grants. An ungranted method fails before the implementation runs. An unrelated entry can run without any adapter grant.

## Authoring a contract

Declare the operation without a body in `src/pkg.voyd`.

```voyd
@external(id: "example:text/format@1")
pub fn format(text: String) -> String
```

The interface ID and function name identify the call independently of the npm package name. Use `namespace:package/interface@major` for WIT generation. Changing the required capabilities, argument types or result breaks the contract. Publish incompatible revisions under a new major version.

```sh
voyd generate adapter ./src --out ./generated
voyd generate adapter ./src --out ./generated --check
```

The first command writes the following files. The second checks them without writing.

| File | Role |
| --- | --- |
| `contract.json` and `contract.ts` | ABI version, interface fingerprints, ordered data schemas and capability IDs |
| `voyd-adapter.ts` | Typed JavaScript implementation and registration helper |
| `voyd_adapter.rs` and `voyd_wire.rs` | Rust trait, data types, registration callbacks and codecs |
| `voyd_portable.rs` | Core Wasm exports for a contract containing only pure synchronous functions |
| `interface.wit` and any numbered siblings | WIT descriptions for each versioned package |

### One portable implementation

For the `format` declaration above, put `Cargo.toml` at the package root next to `generated` and `src`. The provider can share a directory with Voyd source.

```toml
[package]
name = "text-provider"
version = "0.1.0"
edition = "2024"

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
anyhow = "1"
serde_json = { version = "1", features = ["float_roundtrip"] }
```

Implement the trait in `src/lib.rs`. The generated code owns wire conversion and indexes methods by the original interface ID and function name. The provider has no dependency on a particular Wasmtime or executor version.

```rust
#[path = "../generated/voyd_adapter.rs"]
mod bindings;

struct Formatter;

impl bindings::Adapter for Formatter {
    fn format(&self, text: String) -> anyhow::Result<String> {
        Ok(text.trim().to_owned())
    }
}

pub fn adapter() -> bindings::Bindings {
    bindings::bind(Formatter)
}
```

Build a core Wasm library with a Rust toolchain that includes the target. Check the compiled provider against the current source before packaging it.

```sh
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/text_provider.wasm provider.wasm
voyd generate adapter ./src --out ./generated --check --portable provider.wasm
```

Publish the Voyd source and the compiled provider. Consumers need no Rust Wasm target. A minimal `package.json` for this example follows.

```json
{
  "name": "@example/text",
  "version": "1.0.0",
  "files": ["src/pkg.voyd", "provider.wasm"],
  "voyd": {
    "source": "./src/pkg.voyd",
    "adapter": {
      "abi": 1,
      "interfaces": ["example:text/format@1"],
      "portable": "./provider.wasm"
    }
  }
}
```

When a consumer imports `pkg::text` from this custom npm scope, include `"voyd": { "packageDirectories": ["./node_modules/@example"] }` in the consumer's `package.json`. For an entry under `src`, a one-off invocation can use `--pkg-dir ../node_modules/@example`. This locates source during compilation. Adapter selection happens separately.

### Linking Rust directly

To link the same implementation on native, add `"native": "./Cargo.toml"` beside `portable` and ship `Cargo.toml`, `src/lib.rs`, the generated directory and any other crate sources. Include the `rlib` crate type. The native CLI calls the crate's `adapter()` and installs only the selected interfaces.

Rust methods receive owned values. Arrays become `Vec<T>`, bytes become `Vec<u8>`, optional fields use `Option<T>` and variants become enums. The generator reuses identical data shapes in a contract. For larger records it can be helpful to define a local alias for the generated type.

A method with a declared effect row becomes an `async fn` in the Rust trait. For example, an author might declare a lookup as follows.

```voyd
@effect(id: "example.catalog.read")
pub trait Catalog
  @operation(id: "catalog.lookup")
  fn lookup(self, id: i32) -> String

@external(id: "example:catalog/products@1")
pub fn product_name(id: i32): Catalog -> String
```

The generated method for a provider with a database client looks like this.

```rust
impl bindings::Adapter for Products {
    async fn product_name(&self, id: i32) -> anyhow::Result<String> {
        self.client.name_for(id).await
    }
}
```

Grant both `example:catalog/products@1` and `example.catalog.read`. The operation ID on the trait is separate from the external function identity. The runtime drives the provider future on a local Tokio executor. Keep blocking work off that executor. Cancelling a pending invocation drops its future. Arrange any additional work owned by the provider to stop when the future is dropped. Represent recoverable failures as Voyd result values. Returning a Rust error fails the invocation.

### JavaScript providers

A JavaScript module can default-export a descriptor built by the generated helper.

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

Publish the module under a package export such as `"./adapter": "./dist/adapter.js"` and set `node` and/or `browser` to `"./adapter"` in `voyd.adapter`. The package depends on `@voyd-lang/package-adapter`. Its `defineVoydPackageAdapter` helper returns a deeply frozen descriptor scoped to the host. A method receives a host-owned `this.signal` for cooperative cancellation. Pure functions return directly. An effectful implementation may return a value or a promise. Throwing an exception fails the invocation.

### Conformance

Exercise the same public Voyd API from a consumer project with the provider installed. For example, save this in `src/format.test.voyd`.

```voyd
use pkg::text::format

test "format preserves Unicode and trims the edges":
  assert(format("  héllo 🐇 ") == "héllo 🐇")
```

```sh
voyd test src --runtime node --allow-adapter example:text/format@1 --fail-empty-tests
voyd test src --runtime native --allow-adapter example:text/format@1 --fail-empty-tests
```

The native test runner compiles and links once per file, then gives each selected test a fresh process. `--list` only performs discovery. The [cross-host fixture](../../tests/integration/fixtures/adapters) tests nested packets, scalar widths, variants, void results and multiple interfaces through both portable hosts and a linked Rust provider.

## Resolution and trust

| Target | Lookup order inside a selected package |
| --- | --- |
| Node | `node`, `default`, `portable` |
| Browser | `browser`, `default`, `portable` |
| Native | `native`, `portable` |

The Node loader checks installed manifests from the starting directory outward. The nearest installation of a package shadows outer installations. A requested interface must have a unique provider. Native and portable file paths start with `./` and must resolve inside the package, including through symlinks. A broken preferred entry is an error. A JavaScript-only package requires a JavaScript host.

For Node, this example restricts a provider to host-approved interfaces required by the compiled module.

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

Omitting `wasm` loads every explicitly named interface. Restriction filters both the contract and implementation table. For the browser, `voyd generate registry ./src --out ./generated/registry.ts` emits static imports and embeds portable modules as base64. Review the selected providers before bundling. Pass the exported `adapters` to the SDK run. `--check` also works with `generate registry`.

Rust builds can run dependency build scripts. JavaScript and linked Rust execute with the host's permissions. Grant only reviewed providers. A grant limits which Voyd calls reach a provider. It cannot constrain the provider's own access to resources or state retention. Portable modules have no imports, but can still consume CPU and memory. Use external process or worker limits for hard budgets.

## Runtime contracts

The compiled application carries call sites and type metadata in its `voyd.2` section. The hosts derive the expected signature from each site and verify it against the provider. The adapter contract has its own version, currently 1. Fingerprints cover all declared functions per interface, including sorted capability IDs and ordered fields and variants. They detect stale metadata. They provide no authentication. A consumer can require just a subset of methods.

Pure functions use the synchronous `voyd.external(site, args)` import. Effectful calls return [one-shot requests](../rewrite/abi.md) carrying the operation identity and required capability row. The native host scopes access to the invoking task for calls, resumptions, nested conversions and response encoding. Children inherit the current grants. The host rechecks the required capabilities before each call.

Custom DTOs use their representation. External schemas support scalars, arrays, records and named unions of data. Use a named record for a tuple and indexed records for recursive structures. Mutable storage, task handles and raw Wasm references cannot cross this boundary. JavaScript receives `i64` as `bigint`, bytes as `Uint8Array` and union cases as records with a `$variant` discriminator.

### Portable transport v1

This transport uses an isolated core module and the generated JSON contract. WIT files describe the interface for tooling. The current hosts invoke the following core exports directly.

| Item | Contract |
| --- | --- |
| `voyd.adapter.1` | Exactly one custom section containing the UTF-8 JSON contract. All methods must be synchronous with empty capability rows. |
| `memory` | Provider-owned linear memory. The host copies all data and refreshes views after each guest call. |
| `voyd_adapter_alloc(length: i32) -> i32` | Reserve input space and return the unsigned byte offset. |
| `voyd_adapter_call(index: i32) -> i64` | Dispatch by zero-based index into `contract.functions`. Low 32 bits give the reply offset and high 32 bits give its byte length. |

Input is a UTF-8 JSON array in parameter order. A reply is `[true, value]` or `[false, message]`. Each direction has a 64 MiB transport limit. Use one call for a document or batch to amortize serialization. The generated bindings encode `void` as null, signed 64-bit integers as `{"$i64":"-42"}`, bytes as `{"$bytes":[0,255]}` and exceptional floats as `{"$float":"-0"}`, `"NaN"`, `"Infinity"` or `"-Infinity"` using the same tag. Ordinary numeric floats are JSON numbers. Optional fields may be omitted.

The host copies the reply before calling again. A trap discards the provider instance. No pointer into the application's GC heap or host process is given to a provider. The native AOT image embeds trusted local precompilations of both the app and its selected portable modules. See [native packaging and embedding](../rewrite/native.md).
