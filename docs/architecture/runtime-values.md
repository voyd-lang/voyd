# WasmGC runtime values

The compiler links [WasmGC helpers](../../packages/compiler/src/runtime) for these typed operations. The [embedding contract](wasm-abi.md) covers the public interface. A module can run them without host imports. Scalars remain native in ordinary expressions. Polymorphic helpers use an `eqref` vector whose elements preserve the scalar type and bits or carry a reference to a GC aggregate.

A record has an ordered key vector, field values and a concrete type token. Copying a record shares immutable structure. Arrays, deques, byte builders and hash tables mark backing storage as shared when a snapshot becomes independently visible. A write detaches shared storage, including through a record, tuple or trait projection. A field lens reads the current parent again on write, preserving sibling updates and runtime witnesses.

The [snapshot walker](../../packages/compiler/src/runtime/snapshots.voyd) marks each record before following its children. A [typed projection](../../packages/compiler/src/record_code.voyd) marks collection fields in place. It returns null when finished, the child itself for a single remaining field, or a vector for siblings. The walker follows a single child by tail call and links pending sibling vectors only when another batch is waiting. When linking an older runtime without `record.children`, the compiler keeps the earlier vector convention.

A closure pairs a function token with its capture vector. Dynamic calls put captures before arguments. A constant site identifies a closed initializer. Its first read stores a pending marker and publishes a value on success. The [initializer check](../../packages/compiler/src/constants.voyd) rejects cycles through calls, invoked callbacks and witnesses. A pending read at runtime also panics. Unwinding clears the marker, allowing a later attempt in the same instance. The initializer can use its own local handlers and explicitly granted synchronous adapters.

The common Wasm object header contains the kind, type and sharing state. Runtime object format 4 uses packed bytes for the kind and sharing flag and reads them with `struct.get_u`. The type token stays a full `i32`. A typed record also carries an unsigned `i16` index for projection and update. After 65,536 distinct layouts, constructors reuse known layouts and use the general key and value vectors for any new orders. Only objects with an indirect payload carry a separate payload reference. Records with inline fields, collection rings and text spans omit it. A text span stores a backing byte array, byte offset and length. A separate flag controls ownership of the writable tail.

An empty record has no fields to detach. Optimized constructors reuse
one boxed record per declared type, including empty members of unions
that also have payloads. A missing collection lookup reuses a separate
instance-local `None`. Both caches are lazy. Use the type token and
fields to interpret host values, since other producers can create
equivalent records.

## When a read can borrow storage

The [argument planner](../../packages/compiler/src/arguments.voyd) compares the paths of ordinary arguments with exclusive loans on fully supplied calls in parameter order. A parent conflicts with a loan of its child. Sibling fields and independent roots can be read separately. An ordinary parameter can also be forwarded through recursion because the caller already protected it against overlapping loans. Calls with grouped, reordered or defaulted arguments retain the conservative loan check.

Evaluation order matters independently of aliasing. In `d.contains(item.key)`, a field read from a local cannot change `d`. In `d[replace(~d).key]`, the call inside the field receiver can change it. The planner checks the resolved expression tree, including prechecked operands. It keeps snapshots before potential writes and inside handler scopes.

The optimized [Voyd backend](../../packages/compiler/src/snapshots.voyd) tracks escapes through local bindings, projections and direct calls. Analysis starts at stores, returns, captures and unknown uses and follows the inputs backwards, including recursive call edges. A snapshot can disappear only when the input is stable for the whole borrow and no observer retains it. A read through a writable place still needs protection even when the callee only reads.

[Typed records](../../packages/compiler/src/storage.voyd) that cannot contain a mutable value start with their traversal already complete. This includes closed objects with immutable text fields. Structural views can hide fields and require the generic check. A guarded reader for a union variant falls back to the actual layout when an object has a different field order or comes from the host.

The [collection lowering](../../packages/compiler/src/collections.voyd) recognizes a consumed optional from an array read, array pop or dictionary lookup. It stages operands once and loads the payload before executing the success arm. A pop detaches shared storage before shortening it. Dictionary keys are probed once, and slot zero is a hit. If the optional itself escapes, its full tag and payload remain available. Packed scalar pops accept boxed vectors from the host as well.

For `for i in 0..<items.len()`, the loop already checks the bounds of `items.at(i)`. The optimizer reuses that check for a nonnegative literal start and an exclusive `i32` range over the same immutable array or field path. Offset indices and inclusive ends keep the check at the original access.

For `while i < items.len()`, the counter must become a local with a nonnegative `i32` literal assigned immediately before the loop. The final statement must add one. Any other write to the counter or to the root of the array path prevents reuse. Both loop optimizations still snapshot elements that need to survive later writes.

The SDK’s [post-link step](../../packages/sdk/src/selfhost/post-link.ts) runs the [Binaryen optimizer](../../packages/lib/src/lib/binaryen-optimize.ts) at level one with shrinking disabled. A final inlining pass targets small bodies such as a cast followed by a field load. The source map rules still preserve source functions, and a single caller alone cannot force a large body through the final pass. The [optimization parity study](../../apps/benchmarks/results/selfhost-parity.md) records an earlier comparison with the retired TypeScript compiler. The [earlier study](../../apps/benchmarks/results/selfhost-optimizations.md) isolates the effects of individual passes.

## Collection edits and snapshots

The [packed array helpers](../../packages/compiler/src/runtime/packed.voyd)
store a boolean in one byte for optimized `Array<bool>` and
`FixedArray<bool>` values. Loads extend that byte to the ABI's `i32`
lane. The public accessors still take and return boxed elements.
An untyped vector supplied by the host may already use boxed storage,
so reads, writes and copies handle either representation.

Unsigned arrays use the same physical lanes as signed arrays. The
[runtime declarations](../../packages/compiler/src/runtime/elements.voyd)
distinguish them with open WasmGC array types for `u32` and `u64` and
final array types for `i32` and `i64`. These types have no declared
parent. Generic operations such as `$item` can recover the scalar tag
from the backing array before boxing, including for high-bit values.
The compiler checks for the packed helpers in the selected runtime
and keeps reference storage for unsupported lanes.

[Array edits](../../packages/compiler/src/runtime/edits.voyd) check bounds before making the receiver writable. A shift within one vector moves ownership. Copying a slice, extending from another array or detaching shared storage creates additional owners. The runtime marks reachable mutable children in the copied reference slots as shared. Packed numbers need no marking. A range expression can borrow its receiver only if evaluating both endpoints is safe.

[Dictionary edits](../../packages/compiler/src/runtime/dictionaries.voyd) use the key hash and one lookup. The effectful insertion factory runs under an exclusive loan in Voyd. A private integer carries a hash and a vacant slot number across the call. Growth finds a new empty slot using the saved hash. No callback receives an address into resizable storage.

For `update` and `update_or_insert`, first make existing storage unique. A detach shares the retained values, including untouched ones. Lend a local cell containing the chosen value to a synchronous callback. Writes and captures retain the usual snapshot rules. Write back the result on normal completion. In-place changes to an existing nested value have no rollback guarantee. A new entry becomes visible only after both its default and edit return. The continuation guard rejects suspension during either call and preserves outer scope restrictions.

`Dict.keys` and `Dict.values` allocate exactly the required number of slots and copy one column, including snapshot protection for extracted values. Full dictionary and set traversals can scan the whole capacity. Deleting a key closes probe holes and retains capacity. Compaction rebuilds a smaller table when possible, with a minimum capacity of eight and a load limit of three quarters. Equality probes matching keys independently of capacity or traversal order and compares dictionary payloads with ordinary value equality.

## Internal operations

Inputs are listed in pack order. A tilde means that argument must be a storage place, including for implicit receivers. Chain methods write through that place and return void. The compiler reads the original place after the final call, as needed.

| Operation | Inputs | Result and metadata |
| --- | --- | --- |
| `cell`, `read`, `write`, `lens` | value / ~place / ~place, value / ~place | place / value / void / child place for `site.name` |
| `copy` | value | A snapshot. Emit when an independently usable copy is made. A receiver read, temporary in a chain, or assignment from a fresh constructor can use the value directly. |
| `record` | fields in source order | Tagged `site.type` with `site.names` field names. Empty name denotes spread of only the fields in the corresponding `site.inputs` type |
| `field`, `is` | value | Field or variant check for `site.name` |
| `tuple`, `array` | items | Tagged tuple or array with a WasmGC element vector |
| `range` | start, end (null for omitted bounds) | Range. `site.name` is inclusive or exclusive |
| `equal` | left, right | bool. Use `site.types[0]` for declared shape or custom Eq. The type table's equality and hash entries are internal Wasm function ids |
| `hash_value` | value, hasher | void. Hash the selected shape with the same key policy as `equal`, including nested custom witnesses |
| `hasher_write`, `hasher_bytes` | hasher, checked Array of byte integers / hasher, packed Bytes | void |
| `text`, `concat` | fragments / left, right | Interpolation using the declared `site.types` / concatenation |
| `string_byte_len`, `string_rune_len`, `string_to_string`, `string_as_slice` | string or slice | i32 / i32 / String / StringSlice |
| `string_owned` | slice | String backed by a copy of the selected bytes |
| `string_slice`, `string_slice_bytes` | string or slice, start, len | StringSlice measured in Unicode scalars or UTF-8 bytes respectively. Each view retains the backing bytes |
| `string_byte_at`, `string_to_bytes`, `string_from_utf8` | string or slice, index / string or slice / bytes | Optional / Bytes / Result with Utf8Error |
| `string_parse_f64` | validated decimal StringSlice | Optional finite f64 |
| `byte_buffer_new`, `byte_buffer_push`, `byte_buffer_as_bytes` | none / ~buffer, byte / buffer | ByteBuffer / void / Bytes |
| `byte_buffer_extend` | ~buffer, bytes | void. Append the selected region in one copy |
| `bytes_len`, `bytes_at`, `bytes_slice`, `byte_buffer_len` | bytes / bytes, index / bytes, start, count / buffer | i32 / i32 / Bytes / i32 |
| `ref_new`, `ref_get` | initial / ref | Ref / contained value snapshot |
| `ref_update`, `ref_try_update` | ref, callback | callback result / Result of callback result or conflict. Exclusive and synchronous |
| `array_capacity_new`, `dict_capacity_new` | requested element or distinct key count | Empty Array / Dict. Negative counts panic. A table rounds up to a power of two satisfying its load limit and rejects overflow before allocation |
| `array_new`, `array_len`, `array_get`, `array_slice` | none / array / array, index / array, range | Array / i32 / Optional / Array |
| `array_set`, `array_push`, `array_pop` | ~array, index, value / ~array, value / ~array | void / void / Optional |
| `array_at`, `array_update` | array, index / ~array, index, callback | checked element / bool |
| `array_insert`, `array_remove` | ~array, value, index / ~array, index | void / Optional |
| `array_truncate`, `array_extend` | ~array, length / ~array, array | void |
| `fixed_new`, `fixed_copy`, `fixed_get` | array / dst, src, from_index, to_index, count / fixed array, index | FixedArray / FixedArray / Optional |
| `deque_front`, `deque_back` | deque | Optional |
| `deque_new`, `deque_len`, `deque_push_front`, `deque_push_back`, `deque_pop_front`, `deque_pop_back` | none / deque / ~deque, value / ~deque, value / ~deque / ~deque | Deque / i32 / void / void / Optional / Optional |
| `dict_new`, `set_new` | none | Dict / Set. `site.types[0]` key type (else `site.type` first type argument) |
| `dict_set`, `dict_get`, `dict_remove`, `dict_contains`, `dict_len` | ~dict, key, value / dict, key / ~dict, key / dict, key / dict | void / Optional / Optional / bool / i32 |
| `dict_try_insert` | ~dict, key, value | bool. Insert only on a miss |
| `dict_vacant`, `dict_fill_vacant` | dict, key / ~dict, pending, key, value | private i64 (zero on a hit) / void |
| `dict_update`, `dict_update_or_insert` | ~dict, key, edit / ~dict, key, default, edit | bool / void |
| `dict_keys`, `dict_values` | dict | Array |
| `dict_next_key`, `dict_next_value` | dict, ~slot | Optional |
| `table_clear`, `table_compact` | ~dict or ~set | void |
| `set_insert`, `set_remove`, `set_contains`, `set_len` | ~set, key / ~set, key / set, key / set | bool / bool / bool / i32 |
| `iter`, `next` | collection or range / ~iterator | Snapshot cursor / Optional. For user-defined sequences dispatch the resolved methods instead |

Standard variants such as `Some`, `Ok` and `Err` take their specialized type from the producing instruction before widening. Other tags retain their full nominal id and specialization. `Array.with_pair` and user-defined equivalents use ordinary Voyd functions.

## Interpolation

The design leaves compound formatting open. Plain strings and slices interpolate verbatim. Numbers and booleans use their ordinary decimal and Boolean spellings. A compound expression has a deterministic debug display. Records show the public fields of the declared type, in field order, with string values quoted. Unions show the selected variant. Arrays, fixed arrays, tuples and bytes show elements in order. Functions, trait objects, `Ref` and opaque built-ins show a placeholder such as `<function>` or `<Ref>`. Formatting never follows a reference, invokes user code or reads a private field.

The Wasm formatter limits each compound display to six levels, 32 items per container and 4,096 UTF-16 code units. It marks abbreviated output with an ellipsis and preserves Unicode scalar boundaries. These limits apply independently to each interpolation. Use an explicit codec when the result is intended for interchange.

## Storage counters

Dictionary and set metrics cover the table allocator for the current invocation. The table uses open addressing. The hash column and any i32 key or value columns use packed WasmGC arrays of four-byte elements. Other columns count eight bytes per reference independently of pointer compression. Object headers, GC overhead and allocations outside the table are excluded.

Allocated bytes accumulate over the call. Peak live bytes include old and new buffers during growth. The allocator retires the replaced buffer after unique growth. Without explicit drop notifications, it conservatively accounts for shared snapshots and ordinary tables until run end. This measures exact backing storage in the retained-snapshot workloads and gives an upper bound for programs discarding intermediate tables. Copied entries include growth rehashes and snapshot detaches. A resize and detach in the same operation counts one growth and one full-table copy. Replacing an existing key never triggers growth.

## Reproducing the measurements

Run the probes from the repository root using Node 26. The optional report file captures the host version, all counters and individual timing samples.

```sh
VOYD_STORAGE_REPORT=/tmp/voyd-storage.json npx vitest run tests/performance/src/storage.test.ts --silent=false
npm run test:acceptance:measure
```

These observations used Node 26.15.1 and V8 14.6.202.34-node.59 on macOS arm64. The [SDK workload](../../tests/performance/src/storage.test.ts) compiles Voyd source in each optimization mode. Both modes reported the same counters. Each invocation starts with a fresh instance.

| 128-key i32 dictionary workload | Full copies | Allocated bytes | Entries copied | Growth events | Peak live bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Unique owner | 0 | 6,048 | 186 | 5 | 4,608 |
| One retained snapshot | 1 | 9,120 | 314 | 5 | 6,144 |
| Two independently updated copies and the original | 2 | 12,192 | 442 | 5 | 9,216 |

The first two rows held for both 128 and 8,192 replacement rounds with either chained or separate calls. Each round replaced two existing keys. The checksums were 261 and 16,389. The last row writes each copy twice, then reads all three dictionaries, yielding 525.

Direct tail recursion, trait dispatch and a cycle through a closure each reached one live frame at depths 1,024 and 1,000,000. The non-tail control reached 9 frames at depth 8 and 65 at depth 64. A handler called a second recursive function while a depth-24 computation was suspended. The two overlapping descents reached 50 live frames and resumed to return 48.

The separate optimized timing run omitted instrumentation and compilation time. Each sample includes SDK invocation and instance setup. After two warmups per case, seven samples per case alternated order. At 8,192 rounds the median times for separate and chained writes were 0.215 ms and 0.229 ms for a unique owner, and 0.206 ms and 0.201 ms with a snapshot. Machine load affects the timings. Only checksums and counters determine pass or failure.

## Cross-revision timings

The baseline used the public Node SDK from an isolated archive of `c3d72f9d`. The second run used the current WasmGC backend with the same workloads. These are medians in milliseconds for nine warm samples per case, after two warmups. Each sample called the optimized, uninstrumented program through the SDK in a fresh instance, in alternating order, and checked the result. Both processes used the same Node version and machine described above.

| Workload | Starting revision | WasmGC backend |
| --- | ---: | ---: |
| Tail recursion, 1,024 steps | 0.078 | 0.009 |
| Tail recursion, 1,000,000 steps | 0.300 | 0.504 |
| Two mutable counters, 1,000,000 iterations | 0.306 | 0.505 |
| String dictionary, 128 rounds | 0.108 | 0.030 |
| String dictionary, 8,192 rounds | 0.736 | 0.348 |

The recursive function decrements a positive argument and increments an accumulator until zero. The iterative one does the same with `while`. The dictionary test inserts the decimal string keys “0” through “127” with their numeric values, reads “7”, then replaces “7” and “9” with the loop index by separate calls. It returns the saved value plus both final values. String keys let both libraries use their built-in key support. Only construction and optional lookup syntax differed. The earlier library lacks the same built-in integer key contract. The timing comparison uses the common unique-owner case. Only the newer compiler supplies the instrumented snapshot observations above.

The optimized comparison program occupied 50,050 bytes on the WasmGC backend and 11,000 bytes at the starting revision. The sizes include the respective metadata and debug sections. The current artifact carries its dictionary and text implementation and runs without imports. A module with only a scalar entry can omit those helpers.

The starting revision was faster on the two million-step counter workloads. The new compiler checks signed integer overflow. Keeping scalar locals, string keys and table updates inside Wasm avoids host transitions on each iteration. The timing comparison is descriptive. Timing never determines whether a test passes.
