# Compact values in private arrays

[Run the comparison](../../../../scripts/selfhost/representations.mjs) from the repository root after the SDK build and bootstrap. Supply a directory containing a previous stage 3 and its matching runtime objects to include that producer. Save the old directory before rebuilding. The report includes compiler, source and module digests.

```sh
node scripts/selfhost/representations.mjs --before /path/to/prior/selfhost
```

On Apple M5 Ultra, Node 26.15.1 and Wasmtime 51.0.0 with the copying collector, each engine calls the same optimized (`voyd`) Wasm directly. Times are medians of 101 warm invocations after 200 warmups. Each result is checked. Separate disposable modules count executed WasmGC construction instructions, including initialization. The runner checks both engines agree, then repeats at half size to detect per-element allocation. Counts describe Wasm operations before engine optimization. Heap capacity describes the Wasmtime store after the run. Neither is a byte count of live objects in V8.

## Single-field objects (V-515)

[The loop](../../voyd/wrappers.voyd) reserves room for 50,000 elements, pushes each ID and reads a snapshot through a private function. Each sum is 1,249,975,000. The earlier producer came from `88c32a00`. See the [results](wrappers.json).

| Representation | V8 µs | Wasmtime µs | Structs on each engine | Wasmtime GC capacity |
| --- | ---: | ---: | ---: | ---: |
| Earlier FunctionId | 129.75 | 543.17 | 50,002 | 8 MiB |
| Packed FunctionId | 61.08 | 302.63 | 1 | 1 MiB |
| Current i32 | 60.21 | 301.17 | 2 | 1 MiB |

Both current paths use one contiguous 200,000-byte i32 element payload on each engine. The wrapper path builds the ring directly, saving a one-off boxed capacity operand. The earlier wrapper path uses a reference vector and one record per ID. V8 tiering affects short loops. Small differences between the two scalar paths do not establish a speed advantage.

An isolated compiler build replaced the call graph's DFS postorder list with `Array<VertexId>`, where `VertexId` holds one i32. Reverse indexed reads replaced destructive pops. Both appends and reads used i32 helpers and the component walk contained no struct construction. That variant rebuilt itself byte for byte and reproduced the unmodified compiler. Its SHA-256 was `a8af8ebaf9511c453a40c4b992171a510b0572050ca2a4833a3a3f835bcac300`. The trial did not change the bootstrapping sources.

### Compiler IDs and coordinates (V-526)

The compiler now uses the postorder representation above. The [self-host tests](../../../../scripts/testing/selfhost.test.ts) check that its inner walk uses i32 append and read helpers with no record construction. The separate family lookup accepts negative family keys, returns an i32 vertex and uses both packed columns of `Dict<i32, i32>`. A general dictionary of nominal keys and values keeps its record layout for equality, hashing and dispatch. A private wrapper around a String can use the existing Wasm reference directly.

On the [frozen compiler workload](../selfhost-regression/README.md), the V-524 reference executed 9,187,319 WasmGC constructions. The V-523 pin executed 9,256,480 and this build executed 9,201,955. Full table copies stayed at 5,415. The compiler accounts for 150,499 copied entries versus 149,773 at V-524. The runtime objects are unchanged from the pin.

On the reference machine, the initial three-round comparison reported 259.92 ms for a full compile and 195.55 ms for an edit, over the timing limits. Alternating the pinned and changed producers on that same input for 15 measured pairs after five warmups gave median paired changes of +0.5% full and −0.6% edit. A separate repeat of the standard gate passed all compiler metrics at 242.99 ms full and 179.77 ms edit against 235.94 and 175.85 ms. The measurements show timing variation across runs. No threshold or reference changed.

An early version passed each key through a function call. The borrow analysis conservatively copied the graph before evaluating the call, raising full table copies to 10,448. Constructing IDs directly and checking every record initializer for writes restored sharing. A mutating initializer still takes a snapshot.

## Empty variants (V-516)

[The token loop](../../voyd/tokens.voyd) classifies 50,000 leading bytes from a repeated ten-byte sample. Each of five token categories occurs equally often. Both programs scan the same data, append tags to a reserved array, iterate a snapshot and call a private scoring function. The expected score is 150,000. The earlier producer came from `9360f612`. See the [results](tokens.json).

| Representation | V8 µs | Wasmtime µs | Structs on each engine | Wasmtime GC capacity |
| --- | ---: | ---: | ---: | ---: |
| Earlier TokenKind | 391.79 | 1,531.75 | 100,003 | 16 MiB |
| Packed TokenKind | 193.71 | 391.04 | 2 | 1 MiB |
| Manual integer tags | 206.29 | 395.13 | 3 | 1 MiB |

The previous private classifier returned an eqref and called `op.record` for each token. It also allocated key and value vectors. The optimized classifier returns an i32 type token, and the match accepts an i32 directly. The packed array has a 200,000-byte element payload. The remaining construction counts are constant at 25,000 and 50,000 elements. The measurement includes scanning and scoring. It does not include parsing, compilation or text decoding.
