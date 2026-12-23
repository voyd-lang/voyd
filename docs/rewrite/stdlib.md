# Standard library

[The prelude](../../packages/std/src/prelude.voyd) lists automatic imports. Use
`#!no_prelude` to select names explicitly. [The package
root](../../packages/std/src/pkg.voyd) indexes the specialized modules.
All implementations use the same compiler as application code. Only the
bundled sources can declare runtime primitives.

## Try the library

```voyd
pub fn main(): output::Output -> void
  let names = ["Ana", "Kaito", "Bea"]
  let lengths = names.map((name) => name.rune_len())
  let total = lengths.reduce(0, (sum, length) => sum + length)
  print("Total letters: ${total}")
```

For source development, run these commands from the repository root.

```sh
node scripts/bundle-sources.mjs
node apps/cli/bin/vt.js test packages/std/src/library.test.voyd --fail-empty-tests
```

The native checks compile together. They cover algorithms and API behavior.
The frozen language suite separately owns the language-level value, lending,
iteration, handling and lookup rules. Run the full repository suite after
changes to the runtime ABI.

## Typed JSON

```voyd
use std::json

type Book = { title: String, pages: i32, author?: String }

pub fn main() -> i32
  let text = "{\"title\":\"The Tempest\",\"pages\":92}"
  match json::decode<Book>(text)
    Ok { value: book }: book.pages
    Err: -1
```

[The JSON module](../../packages/std/src/json.voyd) exposes two layers.
`parse` and `stringify` work with `DataValue`. The reader retains all object
fields in source order, including duplicates. This lets `decode<T>` report the
path of a duplicate even when the field is nested in an array. The writer
rejects duplicates. Both operations limit nesting to 128 levels. Integer
tokens must fit signed 64-bit storage. Fractional and exponent tokens must
produce finite f64 values.

`encode<T>` and `decode<T>` use the same [typed data contract](data.md) as
the host. The JSON spelling of i64 is a quoted decimal, Bytes is a padded
Base64 string and a union has a `$variant` field. Floating-point output
retains a decimal point or exponent, preserving the distinction between
floating-point and integer tokens even when the number is a whole value.
The typed decoder rejects unknown fields by default. A `JsonError` reports
a UTF-8 byte index and a `DecodeError` reports a category and field path.

## Contracts and choices

- [Array](../../packages/std/src/array.voyd) supports `map`, `flat_map`,
  `filter`, `reduce`, `find`, `partition`, `enumerate`, `zip`, `chunk` and a stable
  merge sort. A sorting predicate tests whether its first input comes before
  its second. `with_pair` is a Voyd method. It checks the indices, lends
  independent locals and commits the two results only after the callback
  returns. [FixedArray](../../packages/std/src/fixed_array.voyd) has fixed
  length. Import `std::fixed_array::fns::all` for explicit generic `get` and
  range-copy functions.
- [Dict](../../packages/std/src/dict.voyd) and [Set](../../packages/std/src/set.voyd)
  require both equality and hashing. Iteration visits one snapshot.
  A dictionary produces `DictEntry<K, V>` values with public `key` and
  `value` fields. Treat the traversal order as unspecified.
- [String and StringSlice](../../packages/std/src/string.voyd) use UTF-8 byte
  offsets for `find`, `byte_at`, parse errors and byte slices. A rune is a
  Unicode scalar value. Slicing through the middle of a scalar panics.
  `trimmed()` removes ASCII whitespace. `split(on: ...)` keeps empty fields.
  Signed integer parsing checks the negative bound before multiplication
  and subtraction so the minimum integer and overflow are distinct outcomes.
- [Bytes](../../packages/std/src/bytes.voyd) is an immutable sequence of
  integers from 0 through 255. Appending to a `ByteBuffer` preserves every
  snapshot previously returned by `as_bytes()`. [ASCII](../../packages/std/src/encoding/ascii.voyd)
  validates all bytes and reports the first one outside 0 through 127.
  [Hex](../../packages/std/src/encoding/hex.voyd) and
  [Base64](../../packages/std/src/encoding/base64.voyd) accept binary input.
  Hex emits lowercase digits. Base64 requires canonical padding, rejects
  nonzero pad bits and emits no line breaks. Both decoders return
  `Result<Bytes, EncodingError>`.
- [Path](../../packages/std/src/path.voyd) operates on slash-delimited text.
  Normalization collapses dot segments and repeated slashes. An absolute
  child in `join` replaces its base. These lexical operations cannot enforce
  host access policy or resolve symlinks.
- [Generator](../../packages/std/src/random.voyd) is a deterministic
  Park–Miller generator for simulations and reproducible tests. Copying the
  generator copies its current state. Bounded samples use rejection and
  `shuffle` uses Fisher–Yates. Keep secrets out of this API.
- [Math](../../packages/std/src/math.voyd) uses direct Wasm instructions for
  f32 and f64 square root, magnitude, rounding, minimum and maximum.
  `round_ties_even` selects the even integer at a midpoint. Floating minima
  and maxima propagate NaN and order negative zero before positive zero.
  `clamp` rejects inverted bounds and NaN bounds.
- [Ref](../../packages/std/src/ref.voyd) updates have a closed empty callback
  row and an additional synchronous execution guard. A conflicting
  `try_update` returns `Err<RefConflict>` before running its callback.
- [Task](../../packages/std/src/task.voyd) belongs to one run. Awaiting a
  successful `Task<void>` returns `Ok<Unit>`. [Time](../../packages/std/src/time.voyd)
  is a trait. A local implementation can control elapsed time without a
  real wait. A granted host clock supplies monotonic and wall time in
  milliseconds and can suspend the current task.

## Explicit capabilities

| Module | Trait | Operation IDs |
| --- | --- | --- |
| `std::output` | `Output` | `voyd.std.output.write` |
| `std::input` | `Input` | `voyd.std.input.read_line` |
| `std::time` | `Time` | `voyd.std.time.sleep`, `voyd.std.time.monotonic_now`, `voyd.std.time.system_now` |
| `std::fs` | `Fs` | `voyd.std.fs.read`, `voyd.std.fs.write` |
| `std::env` | `Env` | `voyd.std.env.get` |
| `std::log` | `Log` | `voyd.std.log.write` |

`print` appends a line feed before calling `Output::write`. The host should
write that exact text. An input line without content is `Some { value: "" }`.
End of input is `None {}`. Environment, file and logging capabilities can
be installed locally or granted individually through SDK handlers. A grant
defines its own namespace and access limits. Importing a module grants no
filesystem or environment access. See [the host representation](data.md)
for typed arguments and outcomes and [runtime values](values.md) for
primitive storage and counters.
