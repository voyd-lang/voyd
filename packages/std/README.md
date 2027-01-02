# Standard library

[The prelude](src/prelude.voyd) lists automatic imports. Use
`#!no_prelude` to select names explicitly. [The package
root](src/pkg.voyd) indexes the specialized modules.
All implementations use the same compiler as application code. Only the
bundled sources can declare runtime primitives.

An **unstable** API is available to use and test. Its name, signature or
behavior may change between releases. Look for `Unstable.` in the generated
API documentation. See [library scope](../../docs/architecture/decisions/std-scope.md)
for the criteria we use to add an API.

For HTML or interactive applications, see the bundled [VX package](../vx/README.md).
For HTTP services, see [web](../web/README.md).

[Result](src/result.voyd) and [Optional](src/optional.voyd) expose `map`, `then`
and `else` directly. Use `map_error` on a result and `filter` on an optional.
See [transforming results and optionals](../reference/docs/language.md#transforming-results-and-optionals)
for the callback signatures and examples.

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
The acceptance suite separately owns the language-level value, lending,
iteration, handling and lookup rules. Run the full repository suite after
changes to the runtime ABI.

## Text and numbers

Use the same methods on `String` and `StringSlice`. These examples use the
**unstable** [parsing and rune APIs](src/string.voyd).

```voyd
use std::string::ParseNumberError

pub fn hex_word(text: StringSlice) -> Result<u32, ParseNumberError>
  text.trimmed().parse_u32(radix: 16)
```

- `parse_i32`, `parse_i64`, `parse_u32` and `parse_u64` accept base 2 through
  36, defaulting to 10. A leading plus is optional. Only a signed parser
  accepts a minus. Omit prefixes, spaces and underscores.
- `parse_f64` and `parse_f32` accept signed decimal text including `.5`, `1.`
  and `2.5e-3`. At least one mantissa digit is required. An exponent needs
  at least one digit after its optional sign. The conversion rounds to
  nearest with ties to even, first to `f64` and then to `f32` if requested.
  Tiny values can round to signed zero. Overflow, `NaN` and infinities are errors.
  JSON imposes its own stricter syntax before conversion.
- Each parser consumes the whole input. `ParseNumberError.index` counts
  bytes from the start of the supplied string or slice. Integer overflow
  points at the first overflowing digit. A missing final digit and floating
  overflow point one past the last byte. An invalid radix points at zero.

Use `text.runes()` to traverse the Unicode scalars in one pass. Each is an
`i32`. `text.rune_indices()` pairs the starting byte offset with each scalar.
For `"éa"` the pairs are `(0, 233)` and `(2, 97)`. A slice starts at zero.
`buffer.push_rune(value)` encodes one scalar into a `ByteBuffer`. A surrogate
or an out-of-range value returns `Err` with [`InvalidRune`](src/bytes.voyd)
and leaves the buffer unchanged.

The unstable [ordering](src/order.voyd) API compares unsigned bytes with
a shorter prefix first. Compare `Bytes` with `Bytes` or mix strings and
slices for UTF-8 order. Import `use std::order::Ordering` and test for
`Less`, `Equal` or `Greater`. For example,
`names.sorted(by: (a, b) => a.compare(b) is Less)` gives the same ordering
as directory listings. Unicode normalization and locale rules are separate
choices. See the [runnable examples](../reference/docs/language.md#runes-and-byte-order).

## Mathematics

Import [`std::math`](src/math.voyd). The following additions are **unstable**.

| Operation | Input |
| --- | --- |
| `min`, `max`, `clamp(n, min: low, max: high)` | Now include `u32` and `u64` |
| `gcd(a, b)` | All four integer types. Two zeros give zero. A signed magnitude that cannot fit panics. |
| `lerp(a, to: b, at: t)` | Now includes `f32`. Values of `t` outside 0 through 1 extrapolate. |
| `tau`, `is_infinite(x)` | A full turn in radians as `f64`, and a test for either infinity in each float width |
| `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2(y, x)` | Angles in radians. `atan2` respects signed zero on the axes. |
| `hypot(x, y)` | Length of a vector, with scaling to avoid intermediate overflow |
| `pow(x, y)`, `exp`, `exp2` | Powers of a base, of `e` and of two |
| `ln`, `log2`, `log10`, `log(x, base: b)` | Natural, binary, decimal and general logarithms |

[Elementary functions](src/math/float.voyd) return the same width as
their inputs. `f32` calls evaluate in `f64` and round once on return.
Zero has natural logarithm negative infinity. Negative arguments give
NaN. A logarithm base must be finite, positive and different from one.
A negative finite base raised to a finite fractional power gives NaN.
Exponent zero gives one. Overflow can produce infinity. Check
`is_finite` if the result will be converted to an integer.

Use a tolerance appropriate to the calculation. Tests check representative
`f64` values within `1e-14 * max(1, abs(expected))`, with separate cases for
tiny values, signed zero, infinities and NaN. Results can differ in the last
few digits across implementations. See the
[vector example](../reference/docs/language.md#mathematics).

For raw IEEE 754 words import [`std::number`](src/number.voyd). The unstable
`bits_u32(f32)` and `bits_u64(f64)` preserve the sign of zero. `bits_f32` and
`bits_f64` interpret unsigned words. Use `to_f32` and `to_f64` for numerical conversion.

## Debugging values

Import [`std::debug::Debug`](src/debug.voyd) to use the trait and the object and union [derivations](../reference/docs/language.md#using-debug). `@derive(Debug)` adds `value.debug()` with declaration-order fields and quoted strings. Explicit `priv` fields are skipped. Use a handwritten implementation when other fields need redaction. Recursive formatting follows the runtime data without cycle detection.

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

[The JSON module](src/json.voyd) exposes two layers.
`parse` and `stringify` work with `DataValue`. The reader retains all object
fields in source order, including duplicates. This lets `decode<T>` report the
path of a duplicate even when the field is nested in an array. The writer
rejects duplicates. Both operations limit nesting to 128 levels. Integer
tokens must fit signed 64-bit storage. Fractional and exponent tokens must
produce finite f64 values.

`encode<T>` and `decode<T>` use the same [typed data contract](../../docs/architecture/data-interop.md) as
the host. The JSON spelling of i64 is a quoted decimal, Bytes is a padded
Base64 string and a union has a `$variant` field. Floating-point output
retains a decimal point or exponent, preserving the distinction between
floating-point and integer tokens even when the number is a whole value.
The typed decoder rejects unknown fields by default. A `JsonError` reports
a UTF-8 byte index and a `DecodeError` reports a category and field path.

### Dictionaries on the wire

Convert a dictionary to entries to retain typed keys, including integers.
The following example sorts the entries to make the encoded order predictable.

```voyd
use std::dict::{ DuplicateKey, DuplicatePolicy }
use std::json

type Failure = json::JsonFailure | DuplicateKey<i32>

pub fn main() -> Result<bool, Failure>
  let scores = Dict<i32, String>().set(7, "Ana").set(10, "Bo")
  let entries = scores.collect().sorted(by: (a, b) => a.key < b.key)
  let text = json::encode(entries)?
  let decoded = json::decode<Array<DictEntry<i32, String>>>(text)?
  let restored = Dict::from_entries(decoded, on_duplicate: DuplicatePolicy::Reject {})?
  Ok { value: restored == scores }
```

`Reject` stops at the first repeated key and returns that key in `DuplicateKey`.
`KeepFirst` keeps the first value. `KeepLast` uses the final value. Both retain
the first key when equal keys have different fields. Use a record when the
wire format calls for a JSON object with known fields.

## Collections

The unstable `map`, `filter` and `reduce` defaults work on both
[sequences and iterators](src/traits.voyd). A sequence starts fresh.
A writable iterator consumes its remaining items. `map` and `filter`
produce arrays immediately in traversal order. `reduce(seed, combine)`
folds left to right and returns the seed if there are no items. All three
forward callback effects. Arrays keep their specialized implementations.

### Accumulating and editing values

Use `reduce` for a value such as a sum. Use `reduce_into` to lend a single
writable accumulator across iterations. The original seed stays unchanged.
This groups words by length without extracting and replacing a growing array
on every iteration.

```voyd
pub fn main() -> i32
  let words = ["a", "by", "to"]
  let groups = words.reduce_into(Dict<i32, Array<String>>()) do(~out, word):
    out.update_or_insert(word.rune_len(), default: () => Array<String>()) do(~bucket):
      bucket.push(word)
  groups[2]?.len() ?? 0
```

| Operation | On a hit | On a miss |
| --- | --- | --- |
| `array.update(i, edit)` or `dict.update(key, edit)` | Edit once and return `true` | Skip the callback and return `false` |
| `dict.update_or_insert(key, default: make, edit)` | Edit once | Call `make` once, edit and insert |
| `dict.try_insert(key, value)` | Keep the entry and return `false` | Insert and return `true` |
| `dict.try_insert_with(key, make)` | Skip `make` and return `false` | Call `make` once, insert and return `true` |

Edits run with exclusive access to the receiver. Both the edit and the
`update_or_insert` default have an empty effect row and must finish synchronously.
Even a locally handled suspension is rejected. A panic can leave in-place
changes to an existing value. Use a separate copy if you need rollback.
`try_insert_with` allows effects while keeping the dictionary on loan. Its
handler cannot mutate the same dictionary. Ordinary value copies retain their
previous contents. Copies of `Ref` still share the referenced storage.

### Traversal and allocation

[Sequence](src/traits.voyd) starts a fresh traversal on each call.
An `Iterator` consumes the remaining items. `find`, `position`, `any` and
`all` stop as soon as the result is known. Iterator positions count from the
start of that call. `collect` allocates an array, and `filter_map` collects
only the present results. Both traits support `reduce_into`. Use
`items.each do(item): visit(item)` to visit items in order. The callback
returns `void` and can request effects. An empty traversal skips it.

| Eager operation | Lazy snapshot | Result |
| --- | --- | --- |
| `enumerate()` | `lazy_enumerate()` | Zero-based index and value pairs |
| `zip(other)` | `lazy_zip(other)` | Pairs up to the shorter length |
| `chunk(of: n)` | `lazy_chunk(of: n)` | Arrays of up to `n` items including a partial tail. `n` must be positive |
| `keys()` and `values()` | `lazy_keys()` and `lazy_values()` | One column in dictionary traversal order |

The eager methods allocate the result arrays immediately. Lazy methods
return reusable sequences that retain their inputs and produce items on demand.
Mutating an input with a live snapshot can require a copy on the next write.
For both columns, iterate the dictionary directly to get `DictEntry<K, V>`
values with public `key` and `value` fields.

### Reserving space

When the expected count is known, `Array<Token>(capacity: n)` and
`Dict<String, Binding>(capacity: n)` start empty with space for at least
`n` elements or distinct keys. They still grow on demand. Zero is valid.
Negative counts and counts that overflow the dictionary's table size panic.
The dictionary accounts for its load limit automatically. A large estimate
uses extra memory and can make full dictionary scans more expensive.

### Indexed collections

- [Array](src/array.voyd) integer reads with `get` and brackets return
  `Optional`. `at(i)` and indexed writes panic outside the array. A slice
  copies its range. An inclusive end becomes exclusive by adding one before
  checking bounds, so `items[0..=-1]` is empty. `extend` accepts any
  sequence. An array argument uses a bulk append, including self-append.
- `insert(value, at: i)` and `split_off(at: i)` accept zero through the
  length and panic outside that interval. Splitting leaves the prefix and
  returns the suffix. `remove(at: i)` returns an optional. Insertion and
  removal shift the tail in order. `truncate(to: n)` drops the excess,
  leaves shorter arrays alone and rejects negative lengths. `clear()`
  releases all elements. Both reuse capacity on unshared storage.
- `swap(i, j)` returns false for an invalid index. Equal valid positions
  succeed without writing. `with_pair` returns false for equal or invalid
  indices. It lends two local values and commits both on normal return.
  `sorted(by: ...)` uses stable merge sort with O(n) extra storage. Supply
  a strict ordering so ties retain their input order.
- [Deque](src/deque.voyd) offers optional `front()` and `back()` reads in
  constant time. Equality follows logical order, including after wrapping.
- [FixedArray](src/fixed_array.voyd) provides optional reads with `get` and
  brackets. `dst.copy_range(from: src, from_index: 0, to_index: 1, count: 2)`
  copies the **whole destination**, then replaces the checked range from
  the original source. Overlap is allowed. These methods replace the former
  `std::fixed_array::fns` import and explicit method type arguments.

### Hash tables

[Dict](src/dict.voyd) and [Set](src/set.voyd) require stable equality and
hashing for keys. Match custom `Eq` with a `Hash` implementation over the
same identity fields. A derived constant hash is safe but can make building
the table quadratic. `Hasher.write(bytes: ...)` accepts packed `Bytes` or a
checked `Array<i32>`. See [key rules](../reference/docs/language.md#equality-and-hashing).

`dict[key]` and `dict.get(key)` preserve the distinction between an absent
key and a stored `None`. Use `dict[key] ?? fallback()` for a lazy default.
`set` chains insertions and replacements. `remove` returns the previous
value if present. `Set.union` and `Set.intersection` retain the receiver's
representative of equal keys. `difference`, `is_subset` and `is_disjoint`
also leave both operands intact.

Lookups take expected constant time for well-distributed, constant-cost keys.
Full traversal can scan the entire capacity. Order is unspecified, but
`keys()` and `values()` align while the dictionary is unchanged. These eager
projections copy only the selected column and require no iterator snapshot.
Deletion retains capacity. `clear()` reuses unshared storage. Use `compact()`
after many deletions to release excess capacity before repeated traversals.
It may reorder entries. Sets compare by membership, dictionaries by keys and
their corresponding values. Values must support equality.

## Storage

Use [`std::storage::raw`](src/storage/raw.voyd) when the application already
has a representation or a host needs only the wire contract. This unstable
module depends on neither JSON nor MessagePack. It returns absent keys as
`None` and reports host failures as `StoreError`.

```voyd
use std::storage::raw::{ PersistentRead, StoreError }

pub fn theme(): PersistentRead -> Result<Optional<String>, StoreError>
  PersistentRead::get("theme")
```

### Typed storage

Use [`std::storage`](src/storage.voyd) for small typed values or collections
of records. Declare a narrow read capability to load a preference. Use
`PersistentStorage` for both reading and writing.

```voyd
use std::storage

let theme = storage::persistent<String>("theme")

pub fn load_theme(): storage::PersistentRead -> Result<String, storage::StorageError>
  let saved = theme.get()?
  Ok { value: saved ?? "system" }

pub fn replace_theme(next: String): storage::PersistentStorage -> Result<String, storage::StorageError>
  let previous = load_theme()?
  theme.set(next)?
  Ok { value: previous }
```

`temporary<T>(name)` has the same `get`, `set` and `remove` methods with
`TemporaryRead`, `TemporaryWrite` and `TemporaryStorage`. The host chooses
the namespace and session lifetime. Use these keys for small JSON values,
such as a tab's draft. Keep credentials out of browser storage. On a missing
key, a read returns `Ok` with `None` and removal succeeds. The read and
write in `replace_theme` are independent operations.

### Conditional writes and ordered scans

Use a collection to check that the value you read is still current before
writing it back. `check_revision` checks the initial database snapshot.
`insert` requires an absent key. Both return `Conflict` at commit if their
precondition fails. A failed commit leaves every participating collection
unchanged. Keep the revision from when editing began. If another writer
changed or deleted the note, present the conflict to the editor and reload
before merging. Reading a fresh revision at save time loses this protection.

```voyd
use std::storage

type Note = { text: String }
let notes = storage::collection<Note>("notes")

pub fn create(key: String, note: Note): storage::CollectionWrite -> Result<Unit, storage::StorageError>
  notes.insert(key, note)

pub fn save(key: String, note: Note, { revision: String }): storage::CollectionWrite -> Result<Unit, storage::StorageError>
  notes.set_if_revision(key, note, revision: revision)

pub fn discard(key: String, { revision: String }): storage::CollectionWrite -> Result<Unit, storage::StorageError>
  notes.remove_if_revision(key, revision: revision)

pub fn recent({ after?: String }): storage::VersionedScan -> Result<storage::VersionedPage<Note>, storage::StorageError>
  notes.scan_versioned(prefix: "work/", reverse: true, limit: 20, after: after)
```

For transactions, `batch.set_if_revision(table, key, value, revision: original)`
and `batch.remove_if_revision(table, key, revision: original)` reserve one
mutation of the row for the whole batch. A second write to that row, in either
order, returns `Conflict` and prevents commit. Combine dependent changes in
memory and stage their final value once. For deliberately ordered writes, use
`batch.check_revision(table, key, original)` and ordinary batch mutations.

Each entry from `recent` includes `key`, `value` and `revision` from the same
snapshot. Pass the entry's original revision to `save` or `discard`. A single
`get_versioned(key)` also returns a value and revision. Use `scan` with
`CollectionRead` when the page needs only keys and values. The two page
formats accept the same cursors and have separate host operations.
The original `Collections` alias still requires only `CollectionRead` and
`CollectionWrite`. Use `VersionedCollections` when you also need
`VersionedScan`, or request that effect alone for a read-only page.

Use sortable keys such as `work/2027-01-05/001`. A scan intersects the
prefix with the inclusive `start` and exclusive `end`, then returns entries
in ascending UTF-8 byte order unless `reverse` is true. The default limit is
50 entries. Pass a present `page.next` to the same query as `after` to
continue. Each page is a separate read. Concurrent writes can affect the
remaining pages.

Stage changes across collections in one database, including secondary
index entries, with `Batch.set`, `insert` and `remove`. Only `commit` uses
`CollectionWrite`. A staging error invalidates the batch. The one-record
methods on a collection commit immediately.

### Value formats

Collections use `storage::msgpack<T>()` by default. Pass
`codec: storage::json<T>()` for typed UTF-8 JSON. Both use the same
[DTO representation](../../docs/architecture/data-interop.md#wire-values).
Use `storage::Codec<T>` to provide pure `encode` and `decode` callbacks
between `T` and `Bytes`. For example, a migration reader can accept old
and new record variants while its writer emits only the new variant.
Reading never rewrites a record. Use a conditional write to migrate it.

A `storage::StorageError` is a provider `StoreError` or a `RecordError`
with the offending key and codec failure. A malformed record fails the
whole page, retaining the field path for structural errors. Creating a
key or collection requires no grant. Supply grants for the operations
your program uses, independently of the database provider.

## Other contracts

- [String and StringSlice](src/string.voyd) use UTF-8 byte
  offsets for `find`, `byte_at`, parse errors and byte slices. A rune is a
  Unicode scalar value. Slicing through the middle of a scalar panics.
  `trimmed()` removes ASCII whitespace. `find` and `split` search in linear
  time. An empty needle matches at zero. `split(on: ...)` keeps empty fields
  and consumes non-overlapping separators. An empty separator leaves the
  input whole. String and slice arrays support `join(separator: ...)`.
  A slice and its `to_string()` view can retain the entire original input.
  Use `to_owned()` to copy just the selected bytes for long-lived text.
  Signed integer parsing checks the negative bound before multiplication
  and subtraction so the minimum integer and overflow are distinct outcomes.
- [Bytes](src/bytes.voyd) is an immutable sequence of
  integers from 0 through 255. Appending to a `ByteBuffer` preserves every
  snapshot previously returned by `as_bytes()`. `extend` accepts those snapshots
  and their slices even across buffer growth. [ASCII](src/encoding/ascii.voyd)
  validates all bytes and reports the first one outside 0 through 127.
  [Hex](src/encoding/hex.voyd) and
  [Base64](src/encoding/base64.voyd) accept binary input.
  Hex emits lowercase digits. Base64 requires canonical padding, rejects
  nonzero pad bits and emits no line breaks. Both decoders return
  `Result<Bytes, EncodingError>`.
- [Path](src/path.voyd) operates on slash-delimited text.
  Normalization collapses dot segments and repeated slashes. An absolute
  child in `join` replaces its base. These lexical operations cannot enforce
  host access policy or resolve symlinks.
- [Generator](src/random.voyd) is a deterministic
  Park–Miller generator for simulations and reproducible tests. Copying the
  generator copies its current state. Bounded samples use rejection and
  `shuffle` uses Fisher–Yates. Keep secrets out of this API.
- [Math](src/math.voyd) uses direct Wasm instructions for
  f32 and f64 square root, magnitude, rounding, minimum and maximum.
  `round_ties_even` selects the even integer at a midpoint. Floating minima
  and maxima propagate NaN and order negative zero before positive zero.
  `clamp` rejects inverted bounds and NaN bounds.
- [Ref](src/ref.voyd) updates have a closed empty callback
  row and an additional synchronous execution guard. A conflicting
  `try_update` returns `Err<RefConflict>` before running its callback.
- [Task](src/task.voyd) belongs to one run. Awaiting a
  successful `Task<void>` returns `Ok<Unit>`. [Clock readings](src/time.voyd)
  require `time::Clock`. Suspending the current task for a delay requires
  `time::Sleep`. Use `time::Time` for both. A test can install the same
  virtual clock for both traits to control elapsed time without waiting.

## Writing text

`print(text)` and `print(text, to: stdout)` write one complete line to
standard output. Use `print(text, to: stderr)` for a separate diagnostic.
Both accept `String` and `StringSlice`. Call `writer.write(text)` to leave
off the line feed. These names and `StringBuffer` are in the prelude.

```voyd
pub fn main(): () -> String
  let buffer = StringBuffer()
  print("Hello", to: buffer)
  assert(buffer.to_string() == "Hello\n")
  buffer.write(" world ".trimmed())
  buffer.to_string()
```

A buffer owns a shared `Ref<ByteBuffer>`. Copies append to the same storage,
and each `to_string()` returns a stable snapshot. The buffer needs no grants.

Implement [`Writer<R>`](src/output.voyd) by defining `write(self, text: String)`.
The default slice method forwards to it. The open effect row lets each concrete
writer supply its own requirements. Keep the concrete type in generic helpers
with a bound like `W: Writer<R>`. A formatter can write a chunk to any such
destination. `print` adds one line feed and returns the result of that single
write. The built-ins return `void` and host I/O failures fail the invocation.
A fallible writer can choose `Result<Unit, E>` and let callers propagate
errors with `print(text, to: file)?`.

## Streaming bytes

The [`std::io`](src/io.voyd) API is **unstable**. For a binary filter, keep
the return type `void` so the CLI prints only the bytes you write.

```voyd
use std::io

pub fn main(): io::Stdio -> void
  match io::copy(io::stdin, to: stdout)
    Ok: void
    Err { error }: panic(error.message)
```

Run with `--grant input.bytes --grant output.bytes`. A read-only helper can
declare just `io::ReadStdin`. Writing bytes needs `io::WriteStdout`. These
grants are independent of line input and text output.

- `source.read(max: n)` accepts a positive bound. `Some` contains one to
  `n` bytes. `None` means EOF. `source.read_exact(n)` returns exactly
  `n` bytes or an error. A short final prefix is consumed.
- `dest.write(chunk)` reports the accepted byte count. `dest.write_all(chunk)`
  retries a short write and rejects a writer that makes no progress.
- `io::copy(source, to: dest, limit: 8192i64)` stops at EOF or the limit,
  leaving later bytes unread. Omit `limit` to copy to EOF. `chunk_size`
  defaults to 65,536. The result counts bytes as an `i64`.
- Read and write errors propagate as `IoError`. A failure or cancellation
  can leave a prefix written. An operation already handed to the OS can
  finish after cancellation.

Implement `io::ByteReader` or `io::ByteWriter` for a custom stream. In
memory, use `io::Cursor(bytes)` and `io::Buffer()`. Copies share a position
or destination. `buffer.as_bytes()` takes an immutable snapshot.

### Streaming files

The unstable `fs::Reader` and `fs::Appender` adapters implement the same
interfaces. A file reader needs only `fs::ReadAt`. This example copies the
bytes after an eight-byte header into an existing or new file. Give it
`--grant fs.read_at:data.bin --grant fs.append:events.bin`.

```voyd
use std::fs
use std::io

pub fn extract(): (fs::ReadAt, fs::Append) -> Result<i64, io::IoError>
  let data = fs::Reader("data.bin", offset: 8i64)
  io::copy(data, to: fs::Appender("events.bin"))
```

Each chunk opens and checks the path again. Concurrent file changes can
affect later reads. Two overlapping reads through the same cursor return
`EBUSY` to the second caller. A failed read leaves the position unchanged.
Use `fs::read_at(path, offset: 0i64, max: 128)` for independent lookups.
`fs::append(path, text)` also accepts a string slice or raw bytes. Appends
from different writers can interleave. Use distinct input and output paths
when copying to EOF so the source cannot grow from the copy itself.

## Updating existing code

| Previous use | Current API |
| --- | --- |
| `std::vx` | [`pkg::vx::static::all`](../vx/README.md) for pure HTML, `pkg::vx::all` for managed applications |
| `std::vx::portable::Html` | `pkg::vx::tree::Html` for generic data, `pkg::vx::portable` for conversions |
| `portable::map_html` and `portable::transform_html` | `view.map_messages(transform)` and `view.filter_map_messages(convert)` on a typed tree |
| `VxRenderer` and `vx.render` | Call `render_static` or `render_document` directly. Remove the renderer grant. |
| `ParseIntError` | `use std::string::ParseNumberError` for all numeric parsers |
| `fs::IoError` | `use std::io` and `io::IoError` for file and stream errors |
| Implicit `Deque` or `FixedArray` | `use std::deque::Deque` or `use std::fixed_array::FixedArray` |
| Implicit bit and wrapping operations | Import from `std::number`. For example, `use std::number::{ bit_and, wrapping_add }` |
| Implicit `exit(code)` | `use std::process` and `process::exit(code)` |
| `std::async::types` | `use std::async::{ Cancelled, Completion }` |
| `std::test` | `assert` and `panic` are in the prelude and [`std::checks`](src/checks.voyd) |

## Logging and exit

Import `use std::log` to send `log::debug`, `log::info`, `log::warn` or
`log::error` through `log::Log`. Each request carries a level and the original
message. A handler decides which records to keep, how to format them and
where to send them. The [diagnostics example](../../examples/diagnostics.voyd)
uses the CLI handler.

Import `std::process` and declare `process::Exit` to call `process::exit(code)` from a public entry. Its return
type is `never`. With the standard grant, a request from any task ends the
whole invocation. The host cancels pending work, including detached tasks,
and waits for `finally` blocks to unwind from the inside out on each stack.
Cleanup may suspend. A failure in the root finalizer can still fail the run.
Hard deadlines or process termination can interrupt cleanup. Use `panic`
for unexpected failures. Returning an integer from `main` still produces an
ordinary value for the host to display.

## Explicit capabilities

| Module | Trait | Operation IDs |
| --- | --- | --- |
| `std::output` | `Output` | `voyd.std.output.write` |
| `std::output` | `Stderr` | `voyd.std.stderr.write` |
| `std::process` | `Exit` | `voyd.std.process.exit` |
| `std::input` | `Input` | `voyd.std.input.read_line` |
| `std::io` | `ReadStdin` | `voyd.std.input.read_bytes` |
| `std::io` | `WriteStdout` | `voyd.std.output.write_bytes` |
| `std::time` | `Clock` | `voyd.std.time.monotonic_now`, `voyd.std.time.system_now` |
| `std::time` | `Sleep` | `voyd.std.time.sleep` |
| `std::fs` | `ReadAt` | `voyd.std.fs.read_at` |
| `std::fs` | `Append` | `voyd.std.fs.append` |
| `std::fs` | `Read` | `voyd.std.fs.read`, `voyd.std.fs.read_dir` |
| `std::fs` | `Write` | `voyd.std.fs.write`, `voyd.std.fs.create_dir`, `voyd.std.fs.remove_file`, `voyd.std.fs.remove_dir`, `voyd.std.fs.rename` |
| `std::env` | `Env` | `voyd.std.env.get` |
| `std::log` | `Log` | `voyd.std.log.write` |
| `std::task` | `TaskRuntime` | Supplied by the runtime through [task intrinsics](src/task.voyd) |

An input line without content is `Some { value: "" }`.
End of input is `None {}`. Environment, file and logging capabilities can
be installed locally or granted individually through SDK handlers. A grant
defines its own namespace and access limits. Importing a module grants no
filesystem or environment access. See [the host representation](../../docs/architecture/data-interop.md)
for typed arguments and outcomes and [runtime values](../../docs/architecture/runtime-values.md) for
primitive storage and counters.

The [CLI file grants](../../apps/cli/README.md#scoped-file-access) let the host
scope the operations independently. `fs.read_dir:content` lists entries.
`fs.read_file:content/*.md` reads matching files. Use `fs.read:content` for
listing and reading all immediate files, or `fs.read:content/**` for the tree.

### Reading a directory

`fs::read_dir("content")` returns `Result<Array<fs::DirEntry>, io::IoError>`.
If a failed read should count as an empty directory, write
`let entries = fs::read_dir("content") ?? []`. The empty array gets its
element type from the result. Use `fs::read_dir("content")?` to pass the
error to the caller instead.

Each entry carries a normalized `parent`, a base `name`, `is_file` and `is_dir`. The CLI hosts list
immediate children in ascending UTF-8 byte order, including hidden names
and excluding `.` and `..`. Links and special files have both flags false.
Use `entry.path()` for the joined path and `entry.read_string()` or
`entry.read_bytes()` to read it with `fs::Read`. The host checks the read grant
separately. A custom `fs::Read::read_dir` implementation supplies `fs::EntryInfo`
with just `name`, `is_file` and `is_dir`. The library adds the parent.

`entry.stem()` and `entry.extension()` follow [`std::path`](../reference/docs/language.md#working-with-file-paths).
For `content/notes.en.md` they return `"notes.en"` and `".md"`. To change
only the suffix, use `path::with_extension(entry.path(), ".html")`.

`fs::create_dir("dist")` returns `Ok` for an existing directory. Declare
`fs::Read` for listing and reading whole files, or `fs::Write` for creating,
writing, renaming and removing. For [incremental transfers](#streaming-files)
use `fs::ReadAt` and `fs::Append`. The
[alias](../reference/docs/language.md#naming-a-group-of-effects) `fs::Fs`
covers all four. Path grants still apply to each operation.

### Changing directory entries

Each `fs::Write` operation returns `Result<Unit, io::IoError>`.
A failure includes a stable `code` and explanatory `message`.

| Call | CLI behavior |
| --- | --- |
| `fs::rename("dist/index.tmp", to: "dist/index.html")` | Publish a regular file under a new name, replacing an existing regular file in the same directory. |
| `fs::remove_file("dist/obsolete.html")` | Remove a regular file. A missing file returns `ENOENT`. |
| `fs::remove_dir("dist/empty-folder")` | Remove one empty subdirectory. A nonempty directory returns `ENOTEMPTY`. |

See [scoped file access](../../apps/cli/README.md#scoped-file-access) for a runnable example and errors.

### Designing public effects

**Group operations by what callers need to do.** Name each capability so a
reader can tell what an exported function may do from its signature alone.
One host can implement several capabilities.

Before adding an operation or changing a group, write down two example
signatures for review.

1. **A narrow use.** Can a caller declare just the behavior it needs? Split
   a group if a routine read-only task, such as listing a directory and
   reading files, would also declare writes. Check for other independent
   actions too, such as reading a clock and sleeping.
2. **A common combination.** Can a caller describe a routine task without
   listing the host's implementation details? Keep operations that serve one
   purpose together. For example, all log levels use `log::Log`. Compose
   independent capabilities when a task needs both, as with `output::Output`
   and `output::Stderr`. Name recurring combinations with a type alias.

An effect row bounds what a function may request. A host grant controls
which requests the host will honor. Review grants separately and preserve
[published capability and operation IDs](../../docs/architecture/wasm-abi.md)
when regrouping effects.
