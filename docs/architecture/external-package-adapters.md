# External package adapters

Use ordinary Voyd when the package can express its work with existing language features and capabilities. The same source then runs on every host that supplies those capabilities. An `@external` declaration lets the package delegate a specific operation to another implementation.

| Package needs | Author supplies | Runs on |
| --- | --- | --- |
| A pure computation in an existing library | One import-free WebAssembly component | Node, browsers and native |
| An async workflow using granted host operations | One portable component with generated suspension bindings | Node, browsers and native |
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
voyd run main.voyd --grant adapter:voyd:markdown/renderer@2
voyd run main.voyd --runtime native --grant adapter:voyd:markdown/renderer@2

voyd build main.voyd -o --target native --aot --include-adapter voyd:markdown/renderer@2
./build/main --grant adapter:voyd:markdown/renderer@2
```

`--include-adapter` selects what may be linked into an executable. `--grant adapter:<interface>` authorizes methods with empty capability rows for one invocation. Use `--grant external:<interface>::<method>` to select just one such method. Repeat each flag for additional interfaces. A portable application built with `--target wasm` keeps its external requirements and receives providers from the host running it.

For an effectful method, approve its capabilities on that method in an [explicit grants file](../../apps/cli/README.md#grants-files). For a request handler, put the selection in `request.grants` or use `--request-grant` for a method with an empty row. No authority flows from startup to requests or between methods. An ungranted method fails before the implementation runs.

## Authoring a contract

Declare the operation without a body in `src/pkg.voyd`.

```voyd
@external(id: "example:text/format@1")
pub fn format(text: String) -> String
```

The interface ID and function name identify the call independently of the npm package name. Use `namespace:package/interface@major` for WIT generation. Changing the required capabilities, argument types or result breaks the contract. Publish incompatible revisions under a new major version.

```sh
voyd generate adapter ./src
voyd generate adapter ./src --check
```

The first command writes to `host/generated` under the package root. The second checks the same files without writing. Use `--out` to override the directory. Keep `src/pkg.voyd` and your implementation outside the generated directory. The generator reads public declarations, including re-exports, before any host code exists. You need only one pass. A package can provide any subset of the host implementations.

For TypeScript grants alone, use `voyd generate bindings ./src --out generated/grants.ts`. The output is self-contained apart from `@voyd-lang/sdk/grants`. A package exporting only `@capability` traits also works with `generate adapter` and emits just `grants.ts`.

```text
text/
  package.json
  src/pkg.voyd
  host/
    node/adapter.ts
    native/Cargo.toml
    native/src/lib.rs
    generated/
    portable/provider.wasm
    portable/provider.wasm.mjs
  dist/
```

Keep the prebuilt component and Jco module together, outside the TypeScript build directory. Packages only need to publish the implementations selected in their manifest.

| File | Role |
| --- | --- |
| `contract.json` and `contract.ts` | ABI version, interface fingerprints, ordered data schemas and capability IDs |
| `grants.ts` | Capability descriptors, handler types and selectors for individual external functions |
| `voyd-adapter.ts` | Typed JavaScript implementation and registration helper |
| `voyd_adapter.rs` | Shared Rust trait and owned data types |
| `voyd_wire.rs` | Direct Rust host registration and codecs |
| `voyd_portable.rs` | Typed canonical ABI bindings and any required suspension support |
| `interface.wit` | One WIT world with versioned interfaces and their dependencies |

### One portable implementation

For the `format` declaration above, put `Cargo.toml` in `host/native`.

```toml
[package]
name = "text-provider"
version = "0.1.0"
edition = "2024"

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
anyhow = "1"

[target.'cfg(target_arch = "wasm32")'.dependencies]
wit-bindgen = { version = "=0.64.1", default-features = false, features = ["macros", "realloc", "std"] }

[target.'cfg(not(target_arch = "wasm32"))'.dependencies]
serde_json = { version = "1", features = ["float_roundtrip"] }
```

Implement the trait in `host/native/src/lib.rs`. The generated Rust bindings use the same trait on both targets. Only a direct native build needs the host codecs and `serde_json`. The provider has no dependency on a particular Wasmtime or executor version.

```rust
#[path = "../../generated/voyd_adapter.rs"]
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

Build the Rust library for the bare Wasm target, then let Voyd assemble and validate the component and generate a synchronous ES module using Jco. The CLI includes the build tools. Check the output against the current source before packaging it.

```sh
rustup target add wasm32-unknown-unknown
cargo build --manifest-path host/native/Cargo.toml --release --target wasm32-unknown-unknown
voyd build adapter host/native/target/wasm32-unknown-unknown/release/text_provider.wasm --out host/portable/provider.wasm
voyd generate adapter ./src --check --portable host/portable/provider.wasm
```

Publish the Voyd source, component and prebuilt bindings. Consumers need no Rust Wasm target. The following `package.json` opts into loading the prebuilt JavaScript on Node.

```json
{
  "name": "@example/text",
  "version": "1.0.0",
  "files": ["src", "host/portable"],
  "voyd": {
    "source": "./src/pkg.voyd",
    "adapter": {
      "abi": 1,
      "interfaces": ["example:text/format@1"],
      "portable": "./host/portable/provider.wasm",
      "bindings": "./host/portable/provider.wasm.mjs"
    }
  }
}
```

The optional `bindings` entry names **trusted executable JavaScript**. The loader checks its component digest for stale builds. Without this entry, Node generates bindings locally from the component at load time, even when a neighboring JS file exists. This adds startup cost. The native host only reads the component. Use `voyd build adapter … --out host/portable/provider.wasm --check` to compare both outputs with a fresh local build.

When a consumer imports `pkg::text` from this custom npm scope, include `"voyd": { "packageDirectories": ["./node_modules/@example"] }` in the consumer's `package.json`. For an entry under `src`, a one-off invocation can use `--pkg-dir ../node_modules/@example`. This locates source during compilation. Adapter selection happens separately.

### Awaiting host operations from a portable adapter

An effectful provider can use a host service without linking to Node or Wasmtime. For example, save this in `src/pkg.voyd`.

```voyd
use std::time::Time

@external(id: "example:text/format@1")
pub fn delayed(value: i32): Time -> i32
```

Generate bindings as above. Use the same crate layout and `adapter()` factory. The portable implementation is ordinary Rust.

```rust
impl bindings::Adapter for Formatter {
    async fn delayed(&self, value: i32) -> anyhow::Result<i32> {
        bindings::host::voyd_std_time_sleep(1).await?;
        Ok(value)
    }
}
```

Publish the component and its prebuilt bindings under `portable` and `bindings`. This implementation runs on native through the component host. The optional `native` entry selects a separately linked crate with direct access to Rust libraries. Generated `bindings::host` operations are for the Wasm target.

Save the following policy as `delayed.json` for the portable implementation. Only `delayed` may sleep. Neither the calling program nor a sibling method receives the clock.

```json
{
  "grants": [
    {
      "kind": "external",
      "external": "example:text/format@1::delayed",
      "grants": ["time.sleep"]
    }
  ]
}
```

```sh
voyd inspect main.voyd --grants delayed.json
voyd run main.voyd --grants delayed.json
voyd run main.voyd --runtime native --grants delayed.json
```

A linked platform implementation owns its own I/O. For that implementation, explicitly approve `"capabilities": ["voyd.std.time"]` on the method. A single delegated operation cannot authorize platform code to use the entire clock.

For custom capabilities, give the trait a stable `@capability` ID. A concrete, immutable instance method with a data-only signature becomes an awaitable helper. Unique methods derive IDs from the trait ID and method name. Use explicit `@operation` IDs for overloads and published methods whose identities must survive renaming. A leading dot makes the operation ID relative to its capability. Generic methods, mutable parameters and non-data signatures are excluded from portable operation tables. Older `@effect` traits retain their original IDs and require explicit operation IDs for portable calls.

The SDK supplies handlers in the selected function's nested `grants`. A portable provider can request only declared operations. Each operation can receive arguments chosen by the provider, so bind handlers to the intended resources. Native hosts use the native `Grants` API.

The [working provider](../../tests/integration/fixtures/adapters/host/native/src/lib.rs) uses timers and relays Unicode text between input and output. Its [Voyd entrypoints](../../tests/integration/fixtures/adapters/src/pkg.voyd) also exercise sibling cancellation.

### Linking Rust directly

To link the same implementation on native, add `"native": "./host/native/Cargo.toml"` beside `portable` and ship `host/native/Cargo.toml`, `host/native/src/lib.rs`, `host/generated` and any other crate sources. Include the `rlib` crate type. The native CLI calls the crate's `adapter()` and installs only the selected interfaces.

Rust methods receive owned values. Arrays become `Vec<T>`, bytes become `Vec<u8>`, optional fields use `Option<T>` and variants become enums. The generator reuses identical data shapes in a contract. For larger records it can be helpful to define a local alias for the generated type.

A method with a declared effect row becomes an `async fn` in the Rust trait. For example, an author might declare a lookup as follows.

```voyd
@capability(id: "example.catalog.read")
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
import { defineAdapter } from "../generated/voyd-adapter.js";

export default defineAdapter({
  "example:text/format@1": {
    format(text) {
      return text.trim();
    },
  },
});
```

Publish the module under a package export such as `"./adapter": "./dist/host/node/adapter.js"` and set `node` and/or `browser` to `"./adapter"` in `voyd.adapter`. The package depends on `@voyd-lang/package-adapter`. Its `defineVoydPackageAdapter` helper returns a deeply frozen descriptor scoped to the host. A method receives a host-owned `this.signal` for cooperative cancellation. Pure functions return directly. An effectful implementation may return a value or a promise. Throwing an exception fails the invocation.

### Conformance

Exercise the same public Voyd API from a consumer project with the provider installed. For example, save this in `src/format.test.voyd`.

```voyd
use pkg::text::format

test "format preserves Unicode and trims the edges":
  assert(format("  héllo 🐇 ") == "héllo 🐇")
```

```sh
voyd test src --runtime node --grant adapter:example:text/format@1 --fail-empty-tests
voyd test src --runtime native --grant adapter:example:text/format@1 --fail-empty-tests
```

The native test runner compiles and links once per file, then gives each selected test a fresh process. `--list` only performs discovery. The [cross-host fixture](../../tests/integration/fixtures/adapters) tests nested packets, scalar widths, variants, multi-page slices, void results and multiple interface versions through both portable hosts and a linked Rust provider. It also checks failed calls, mismatched WIT, partial grants and reuse of the native build cache.

## Resolution and trust

| Target | Lookup order inside a selected package |
| --- | --- |
| Node | `node`, `default`, `portable` |
| Browser | `browser`, `default`, `portable` |
| Native | `native`, `portable` |

The Node loader checks installed manifests from the starting directory outward. The nearest installation of a package shadows outer installations. A requested interface must have a unique provider. Native and portable file paths start with `./` and must resolve inside the package, including through symlinks. A broken preferred entry is an error. A JavaScript-only package requires a JavaScript host.

For Node, this example restricts a provider to host-approved interfaces required by the compiled module.

```js
import { createSdk, grant, loadVoydPackageAdapters } from "@voyd-lang/sdk";

const result = await createSdk().compile({ entryPath: "./src/main.voyd" });
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const adapters = await loadVoydPackageAdapters({
  startDir: process.cwd(),
  interfaceIds: ["example:text/format@1"],
  wasm: result.wasm,
});
await result.run({
  entryName: "main",
  grants: adapters.map(provider => grant.adapter(provider)),
});
```

Omitting `wasm` loads every explicitly named interface. Restriction filters both the contract and implementation table. For the browser, `voyd generate registry ./src --out ./generated/registry.ts` emits static imports. For a portable fallback it embeds the component as base64, copies declared prebuilt bindings after checking the digest and writes `.d.mts` declarations. It generates bindings at build time only if the package omits them. Keep these files together. Review the selected providers before bundling. Select the methods to grant from the exported `adapters`. `--check` also works with `generate registry`. The browser loads no Jco toolchain and needs no runtime JavaScript generation.

### Limiting access to one method

A platform provider that implements `product_name` can be granted just that function. The `Catalog` descriptor identifies the approved capability. The program receives no independent access to `Catalog.lookup` or to a write function on the same adapter.

```ts
import { grant } from "@voyd-lang/sdk/grants";
import { Catalog, externals } from "./host/generated/grants.js";

const lookup = grant.external(externals.productName, provider, {
  capabilities: [Catalog],
});
```

A portable component that needs to call the host's lookup operation must receive an implementation. The host can delegate a different implementation to each external function.

```ts
const delegated = grant.external(externals.productName, component, {
  grants: [Catalog.lookup(id => products.get(id) ?? "unknown")],
});
```

Use `grant.adapter(provider, { functions: [externals.productName], capabilities: [Catalog] })` for an explicit list. The shorthand `grant.adapter(provider)` includes only functions with empty rows. Supplying capability approvals without a function list additionally selects every fully approved row. Pin a function list when newly added methods should stay denied.

Rust builds can run dependency build scripts. JavaScript and linked Rust execute with the host's permissions. Grant only reviewed providers. A grant limits which Voyd calls reach a provider. It cannot constrain the provider's own access to resources or state retention. Portable modules have no imports, but can still consume CPU and memory. Use external process or worker limits for hard budgets.

## Runtime contracts

The compiled application carries call sites and type metadata in its `voyd.2` section. The hosts derive the expected signature from each site and verify it against the provider. The adapter contract has its own version, currently 1. Fingerprints cover all declared functions per interface, including sorted capability IDs, typed operation tables, ordered fields and variants. They detect stale metadata. They provide no authentication. A consumer can require just a subset of methods.

Pure functions use the synchronous `voyd.external(site, args)` import. Effectful calls return [one-shot requests](wasm-abi.md) carrying the operation identity and required capability row. The native host scopes access to the invoking task for calls, resumptions, nested conversions and response encoding. Children inherit the current grants. The host rechecks the required capabilities before each call.

Custom DTOs use their representation. External schemas support scalars, arrays, records and named unions of data. Use a named record for a tuple and indexed records for recursive structures. Mutable storage, task handles and raw Wasm references cannot cross this boundary. JavaScript receives `i64` as `bigint`, bytes as `Uint8Array` and union cases as records with a `$variant` discriminator.

### Portable components

The application remains a WasmGC core module. Only a portable package provider is a WebAssembly component. The Voyd declaration supplies the API. Its generated WIT world defines the component boundary. For the example above it is equivalent to the following.

```wit
package example:text@1.0.0;

interface format {
  format: func(arg0: string) -> result<string, string>;
}

world voyd-provider {
  export format;
}
```

Each pure method returns a WIT `result<T, string>`. The error arm carries a provider failure. A user-declared Voyd `Result` is data inside the success arm. A `void` method returns `result<_, string>`. The renderer, for example, returns a list of variants with record payloads. The [generated WIT](../../packages/markdown/host/generated/interface.wit) shows the complete shape.

| Voyd | WIT | JS package API | Rust provider |
| --- | --- | --- | --- |
| `bool`, `i32`, `i64` | `bool`, `s32`, `s64` | `boolean`, `number`, `bigint` | `bool`, `i32`, `i64` |
| `f32`, `f64` | `f32`, `f64` | `number` | `f32`, `f64` |
| `String`, `Bytes` | `string`, `list<u8>` | `string`, `Uint8Array` | `String`, `Vec<u8>` |
| `Array<T>` | `list<T>` | Array | `Vec<T>` |
| Record, optional field | `record`, `option<T>` | Object, omitted property | Struct, `Option<T>` |
| Empty object | A one-case `enum` with value `unit` | Empty object | Empty struct |
| Named union | `variant` | Object with `$variant` | Enum |

The supported profile has one import-free core module and synchronous canonical ABI exports. Effectful methods return typed steps. The core contains one `voyd.adapter.1` section with the UTF-8 JSON **descriptor**. The descriptor preserves source names, versioned IDs, public types and fingerprints. Calls use the canonical ABI and never serialize arguments or replies as JSON. The component has no WASI imports, native component tasks, resources or JSPI dependency.

- **Wasmtime** validates the component type and exported signatures before installation. It binds conversions per call site, including custom DTO representations, and uses a shared store for pure methods and an isolated store per effectful invocation. The host uses native component values and a typed buffer call for `Bytes` to `Bytes`. AOT images precompile the component and application during the same local build.
- **JavaScript** uses generated Jco bindings with the core extracted from those same component bytes. Generation verifies the canonical definitions and wiring against the world while allowing top-level producer metadata to vary. Static bindings contain no second copy of the core. For a verified component method the JS host converts WasmGC values directly to and from Jco records, numeric typed arrays and variants. Custom codecs and wrapped cases retain the context-aware conversion path. A wrapped JavaScript method or a second copy of the adapter library also uses the checked public API.
- **Ownership** stays separate. Each side receives owned values. A trap discards the failed provider instance. An ordinary WIT error leaves it usable. Each direction allows 64 MiB of variable-length data, charging UTF-8 bytes, raw bytes, the width of numeric list elements and one slot per other list element plus its nested data. This transfer check does not cap the provider heap or execution time.

### Suspension protocol and decisions

* **Typed operations.** The compiler records eligible operations in canonical ID order on the external call site. The descriptor and function fingerprint include each operation ID, capability and ordered data signature. Portable dispatch verifies the table against the application. Direct platform providers only need the declared function signature and capability IDs because they implement I/O themselves.
* **One outstanding request.** The public Rust trait keeps its async signature. The generated entry polls the future until completion or a host request. Its WIT result contains either a provider error or a step variant. The `done` case carries the external result. Each `opN` case carries that operation's argument tuple. The companion `resume-*` function accepts a matching typed reply variant and produces the next step. A void payload is absent. The scheduler awaits the granted operation with the same cancellation and termination rules as an ordinary host request.
* **Lifetime.** Each effectful call gets a fresh instance of the compiled component. Only that invocation owns its pending Rust future. The host discards the instance on completion, cancellation, trap or handler error. Concurrent calls cannot exchange replies. No application store borrow spans an await. The tradeoff is per-call instantiation and no persistent in-component state between effectful calls. Store shared resources in the host. Dropping a component does not run Rust destructors inside it, so external resources need host-managed cleanup.
* **Scope.** A Rust provider can await several operations sequentially. Spawn concurrent work in Voyd or inside the host service. The generated poller supports futures driven by those requests. It has no Tokio executor inside Wasm. A future that yields without issuing a request fails. The separate pending-call driver on each backend can later use Component Model async while retaining the same application contracts, provider trait and grant checks. Such a transport would need new bindings and its own validation.

### Migration

Regenerate the bindings, update the Rust target dependencies, rebuild from the provider source and publish the resulting component. Retire old numbered WIT files and raw transport modules. The CLI rejects the earlier core-only format. Application imports, interface IDs, grants, generated provider trait and JS helper signatures stay the same. Hosts using the low-level JS factory now supply the component bytes and matching generated bindings together. See [the embedding example](../../packages/package-adapter/README.md) and [Bunny measurements](../../apps/benchmarks/results/adapter-performance.md).
