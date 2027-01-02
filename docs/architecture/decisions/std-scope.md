# What belongs in Voyd’s standard library?

Start with the thing two independent Voyd programs need to agree on. A
common representation, a language operation or a portable host contract
belongs in `std`. So does a broadly useful algorithm on those values when
callers can agree on its meaning. Sorting by UTF-8 bytes qualifies. Sorting
by the reader’s preferred locale needs additional policy.

## Where to put an API

| Place | Test | Examples |
| --- | --- | --- |
| [Prelude](../../../packages/std/src/prelude.voyd) | Is the name essential to ordinary code or language syntax, and worth introducing in every module? | `Result`, `Array`, `assert` |
| Explicit `std` import | Does the operation mean the same thing in unrelated programs and across hosts? | `math::hypot`, `path::join`, `io::copy` |
| Package | Does it select an application model, request lifecycle, storage engine or service policy? | [VX](../../../packages/vx/README.md), [web](../../../packages/web/README.md), [auth](../../../packages/auth/API.md) |
| Private implementation | Can maintainers reasonably change the representation without asking callers to migrate? | Generated Unicode tables, iterator state, rendering bookkeeping |

Decide distribution separately. The [bundler](../../../scripts/library-sources.mjs)
ships `std`, `pkg::vx` and `pkg::web` with Voyd. Language support for
[markup providers](../../../packages/reference/examples/markup.voyd) lets a
package own its HTML model, application loop, browser services and rendering
policy. The compiler supports providers independently of any one framework.

## What we keep

The [package root](../../../packages/std/src/pkg.voyd) lists the public modules.

| Modules | Responsibility |
| --- | --- |
| `optional`, `result`, `range`, `subscript`, `traits`, `ref` | Shared value, iteration and mutation contracts |
| `number`, `string`, `bytes`, `order` | Primitive operations, parsing, Unicode scalars and bytewise comparison |
| `array`, `fixed_array`, `dict`, `set`, `deque` | General containers with consistent equality, iteration and lending rules |
| `math`, `random`, `path`, `encoding` | Portable algorithms, seeded generators and lexical paths |
| `data`, `meta`, `json`, `msgpack` | [Typed data and interchange](../data-interop.md) used at package and host boundaries |
| `async`, `task`, `time`, `input`, `output`, `io`, `process`, `env`, `fs`, `log` | Execution, cancellation and host services |
| `storage` | Keys, opaque revisions, ordered scans and atomic commits across [providers](../storage-and-auth.md), with typed adapters layered above them |
| `debug`, `checks`, `version`, `prelude` | Diagnostics, runtime checks, version and name discovery |

Application schemas and migrations belong with their packages. A new codec
needs a concrete interoperability reason to enter `std`. A useful library
can start life as a package even when we expect most users to want it.

## Review a change

1. Show two callers. Start with a small use and a realistic combination.
   For effects, check both exported signatures and a local implementation.
   Describe the [operations and grants](../../../packages/std/README.md#designing-public-effects)
   on both hosts. Importing a capability grants no access.
2. Follow existing conventions. Pair string and slice operations, match
   numeric widths and define error, boundary and rounding behavior. A
   traversal on a sequence starts fresh. One on an iterator consumes the
   remaining items. Keep callback effects visible.
3. Check what the import brings into analysis. `std::storage::raw` must
   work without JSON and MessagePack. `pkg::vx::tree` owns data trees.
   `pkg::vx::static` can validate URLs and render HTML without browser
   services, the app loop or server rendering. `std::all` must stay free
   of VX. Check this with [SDK analysis](../../../packages/sdk/src/analysis.ts).
   The source graph measures dependencies, not output size.
4. Mark new public contracts **Unstable** in the API documentation. Specify
   expected behavior and test it before broadening the audience. Use
   [library tests or conformance](../../testing/ownership.md) according to
   who owns the behavior. Update the [reference](../../../packages/reference/docs/language.md)
   and provide a [migration path](../../../packages/std/README.md#updating-existing-code)
   when a public name changes.
