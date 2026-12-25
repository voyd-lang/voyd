# WasmGC runtime values

The compiler links [WasmGC helpers](../../packages/compiler/src/codegen/wasm) for these typed operations. The [embedding contract](abi.md) covers the public interface. A module can run them without host imports. Scalars remain native in ordinary expressions. Polymorphic helpers use an `eqref` vector whose elements preserve the scalar type and bits or carry a reference to a GC aggregate.

A record has an ordered key vector, field values and a concrete type token. Copying a record shares immutable structure. Arrays, deques, byte builders and hash tables mark backing storage as shared when a snapshot becomes independently visible. A write detaches shared storage, including through a record, tuple or trait projection. A field lens reads the current parent again on write, preserving sibling updates and runtime witnesses.

A closure pairs a function token with its capture vector. Dynamic calls put captures before arguments. A constant site identifies a closed initializer. Its first read stores a pending marker and publishes a value on success. A recursive dependency panics. Unwinding clears the marker, allowing a later attempt in the same instance. The initializer can use its own local handlers and explicitly granted synchronous adapters.

The common Wasm object header contains the kind, type and sharing state. Only objects with an indirect payload carry a separate payload reference. Records with inline fields, collection rings and text spans omit it. A text span stores a backing byte array, byte offset and length. A separate flag controls ownership of the writable tail.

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
| `hasher_write` | hasher, bytes | void |
| `text`, `concat` | fragments / left, right | Interpolation using the declared `site.types` / concatenation |
| `string_byte_len`, `string_rune_len`, `string_to_string`, `string_as_slice` | string or slice | i32 / i32 / String / StringSlice |
| `string_slice`, `string_slice_bytes` | string or slice, start, len | StringSlice measured in Unicode scalars or UTF-8 bytes respectively. Each view retains the backing bytes |
| `string_byte_at`, `string_to_bytes`, `string_from_utf8` | string or slice, index / string or slice / bytes | Optional / Bytes / Result with Utf8Error |
| `string_parse_f64` | validated decimal StringSlice | Optional finite f64 |
| `byte_buffer_new`, `byte_buffer_push`, `byte_buffer_as_bytes` | none / ~buffer, byte / buffer | ByteBuffer / void / Bytes |
| `bytes_len`, `bytes_at`, `bytes_slice`, `byte_buffer_len` | bytes / bytes, index / bytes, start, count / buffer | i32 / i32 / Bytes / i32 |
| `ref_new`, `ref_get` | initial / ref | Ref / contained value snapshot |
| `ref_update`, `ref_try_update` | ref, callback | callback result / Result of callback result or conflict. Exclusive and synchronous |
| `array_capacity_new`, `dict_capacity_new` | requested element or distinct key count | Empty Array / Dict. Negative counts panic. A table rounds up to a power of two satisfying its load limit and rejects overflow before allocation |
| `array_new`, `array_len`, `array_get`, `array_slice` | none / array / array, index / array, range | Array / i32 / Optional / Array |
| `array_set`, `array_push`, `array_pop` | ~array, index, value / ~array, value / ~array | void / void / Optional |
| `fixed_new`, `fixed_copy`, `fixed_get` | array / dst, {from, to_index, from_index, count} / array, index | FixedArray / FixedArray / Optional |
| `deque_new`, `deque_len`, `deque_push_front`, `deque_push_back`, `deque_pop_front`, `deque_pop_back` | none / deque / ~deque, value / ~deque, value / ~deque / ~deque | Deque / i32 / void / void / Optional / Optional |
| `dict_new`, `set_new` | none | Dict / Set. `site.types[0]` key type (else `site.type` first type argument) |
| `dict_set`, `dict_get`, `dict_remove`, `dict_contains`, `dict_len` | ~dict, key, value / dict, key / ~dict, key / dict, key / dict | void / Optional / Optional / bool / i32 |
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
VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'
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

The recursive function decrements a positive argument and increments an accumulator until zero. The iterative one does the same with `while`. The dictionary test inserts the decimal string keys “0” through “127” with their numeric values, reads “7”, then replaces “7” and “9” with the loop index by separate calls. It returns the saved value plus both final values. String keys let both libraries use their built-in key support. Only construction and optional lookup syntax differed. The earlier library lacks the same built-in integer key contract. The timing comparison uses the common unique-owner case. Only the rewrite supplies the instrumented snapshot observations above.

The optimized comparison program occupied 50,050 bytes on the WasmGC backend and 11,000 bytes at the starting revision. The sizes include the respective metadata and debug sections. The current artifact carries its dictionary and text implementation and runs without imports. A module with only a scalar entry can omit those helpers.

The starting revision was faster on the two million-step counter workloads. The new compiler checks signed integer overflow. Keeping scalar locals, string keys and table updates inside Wasm avoids host transitions on each iteration. The timing comparison is descriptive. Timing never determines whether a test passes.
