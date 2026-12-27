# Data and host interoperability

The declarations in [meta.voyd](../../packages/std/src/meta.voyd), [data.voyd](../../packages/std/src/data.voyd), [msgpack.voyd](../../packages/std/src/msgpack.voyd) and [json.voyd](../../packages/std/src/json.voyd) define the source API.

```voyd
use std::meta::{ Shape, shape_of }
use std::data::{ DecodeError, DecodeOptions, IgnoreUnknownFields }
use std::msgpack::{ encode, decode }

type Profile = { id: i32, nickname?: String }

pub fn describe() -> Shape
  shape_of<Profile>()

pub fn round_trip(profile: Profile) -> Result<Profile, DecodeError>
  let bytes = encode<Profile>(profile)?
  decode<Profile>(bytes)

pub fn read_older_format(bytes: Bytes) -> Result<Profile, DecodeError>
  let options = DecodeOptions { unknown_fields: IgnoreUnknownFields {} }
  decode<Profile>(bytes, options: options)
```

## Type identity and inspection

Exact storage checks use canonical type IDs. Structural record fields and union members are sorted only for those IDs. A declaration can present its own order, names and documentation, including through generic arguments. For example, two aliases for the same record can name different fields first. A declared single-member union retains a discriminator and a `UnionShape`. Narrowing exposes its nominal member.

For explicit inspection and web route metadata, the compiler records the requested spelling in `Artifact.types` and puts its key in `site.types`. External operations carry these keys in their parameter and result metadata. A projection's `canonical` field points to the shared runtime type. OpenAPI displays each route's declarations, and adapter fingerprints preserve the external signature's field and variant order even if the compiler encountered an equivalent alias first.

`Shape.root` contains the first occurrence of a record, union, array or tuple inline. A repeated or recursive occurrence uses `RefShape.key`. Resolve that key with `shape.resolve(key)` using the same graph. Keys belong to a single graph. Two instantiations such as `Node<i32>` and `Node<String>` have independent definitions. A custom representation may recurse through a container such as `Array<Branch>`. The compiler rejects cycles consisting solely of custom conversions since they would consume no input.

The compiler checks the full reachable graph for ordinary data requests. Callbacks, trait values, shared handles, dictionaries and private storage require a supported public representation. `try_shape_of<T>()` yields `None` for unsupported types. `shape_of<void>()` gives `UnitShape`. Decoding requires a value-bearing type.

For a `Dict<K, V>` with data-compatible keys and values, `collect()` produces `Array<DictEntry<K, V>>`. Each entry has public `key` and `value` fields. Sort the array explicitly if the encoding must be deterministic. This representation retains repeated keys in untrusted input until `Dict::from_entries` applies the chosen `DuplicatePolicy`. See the [typed JSON round trip](../../packages/std/README.md#dictionaries-on-the-wire). A string-keyed dictionary uses the same explicit conversion.

Object and variant fields [inherit their type's visibility](../../packages/reference/docs/language.md#visibility-and-exports). A `priv` field prevents automatic encoding and decoding of the whole value. For a module-local data type, `obj Reply { pub message: String }` makes the field available to codecs while keeping the name `Reply` local.

## Wire values

| Voyd | JavaScript and MessagePack | Typed JSON |
| --- | --- | --- |
| `bool`, `i32`, `f32`, `f64` | Boolean or number, with signed integer range checks and f32 rounding | Boolean or finite number |
| `u32` | Integer number in the range 0 through 4,294,967,295 | Nonnegative integer |
| `u64` | Unsigned 64-bit `bigint`, also accepting nonnegative safe integer numbers | Decimal string on output, also accepting nonnegative safe integers on input |
| `i64` | Signed 64-bit `bigint`, also accepting safe integer numbers | Decimal string on output, also accepting exact signed integers on input |
| `String` | Unicode string | Unicode string |
| `Bytes` | Copied `Uint8Array` or MessagePack binary data | Canonical padded Base64 |
| Arrays and tuples | Arrays, with exact tuple length | Arrays |
| Public records | Objects with named fields | Objects with named fields |
| Named unions | Objects with `$variant` and the selected member's fields | Same as JavaScript |

A missing optional field becomes `None`. A present property becomes `Some` after validation. A supplied null counts as a value. A standalone optional follows the union convention, for example `{ $variant: "Some", value: 42 }`. A unique variant uses its short name. Alternatives sharing a name use their full specialized IDs.

`std::json::decode` distinguishes integer tokens from floating-point tokens. For an `i32` field, `1` succeeds while `1.0` and `1e0` are floating-point inputs and fail with `TypeMismatch`. An `i64` field also accepts a quoted signed decimal integer. A quoted `u64` accepts one to twenty decimal digits without a sign, checked against the maximum value. The structural `DataValue` representation uses `DataI64` for `u32` and decimal `DataString` for `u64`. MessagePack preserves full-width `u64` values with the uint64 encoding. When JavaScript has already parsed JSON, the original token spelling is unavailable. The host checks that the resulting number is a safe integer in range.

MessagePack retains the sign of floating-point zero. The encoder writes negative zero as an IEEE 754 float and leaves surrounding integer widths and binary data independent of that choice. Signed integer types have a single zero.

An implementation of `CustomDto<T, Representation>` supplies pure `write` and `read` conversions. The compiler connects concrete Wasm functions to the type's metadata. Inspection, codecs, exported functions, effect handlers and routes use the same representation. When a custom type is itself a union alternative, its representation goes in a `value` field alongside the discriminator. This accommodates scalar and array representations. The same wrapping keeps an ordinary payload's quoted `'$variant'` field distinct from the union tag.

Version 1 of the external package adapter ABI describes a tree of scalars, arrays, records and unions. The compiler checks both sides of each `@external` signature and reports recursive schemas and tuples at the declaration. A named record can represent a pair in this ABI. Regular JavaScript exports, effect handlers and typed codecs support tuples and recursive data directly.

The adapter contract also records the required capability IDs for each function. A pure function declares an empty list. Calling an effectful adapter requires a matching contract and explicit grants for every capability in that list.

## Validation and failures

The compiler and host share the [type graph planner](../../packages/lib/src/lib/data-plan.ts). The compiler generates WasmGC conversion code and links the binary reader and writer for modules using MessagePack. Custom witnesses run synchronously in the module. Voyd JSON syntax and the typed data projections also execute there.

At a JavaScript boundary, the host prepares the entire graph before decoding. It caches the graph by artifact and requested type. A prepared decoder can receive a fresh execution context from the same artifact. Web routes supply each request's own grants when invoking a custom conversion.

Unknown input fields are rejected at every depth by default. `IgnoreUnknownFields` only changes this one check. It preserves duplicate checks, required fields and type validation. A typed structural projection emits only its declared fields. `DataObject` and `DataVariant` store fields as ordered arrays, keeping duplicate names visible to the validator.

MessagePack input contains exactly one value. The reader checks each length before reading bytes, validates UTF-8 strictly, accepts string map keys and rejects extension tags. It grows arrays from consumed elements without reserving the size in an untrusted header. The runtime bounds nesting at 128 levels. Invalid encoding and excessive nesting are recoverable errors.

Host failures expose `VoydDataError`. Fallible codecs return `Err` with a `DecodeError`. Both include a category, expected and actual kinds, a message and a path such as `$.items[2].id`. Custom rejections retain the code and message from `CustomDtoError`. A panic in a custom conversion still unwinds.

## Checks

Run `npx vitest run packages/js-host/src/data/__tests__/boundary.test.ts tests/integration/src/data.test.ts` from the repository root. The host units exercise JavaScript property access, prepared graphs and byte ownership. The SDK integration fixture compiles once per optimization mode and checks real Wasm conversions, graph references, operation calls, named unions, MessagePack and JSON.
