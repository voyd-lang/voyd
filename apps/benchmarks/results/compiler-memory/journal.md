# Compiler optimization journal

The [final report](README.md) compares three fixed inputs and links the
raw samples. Entries below are chronological. An intermediate result
can describe a prototype or a failed check. For the final disposition,
see [the closing entry](#verify-the-combined-compiler-and-sdk).

- [Main integration](#integrate-main-through-804) and [retained graphs](#attribute-retained-memory-on-the-merged-project)
- [Body retention](#retain-directly-editable-bodies-and-pack-the-rest) and [syntax storage](#store-large-function-bodies-in-preorder)
- [Host transfers](#bound-byte-transfers-and-avoid-copying-fresh-output-twice) and [input reuse](#keep-uploads-available-while-the-guest-retains-them)
- [Runtime layout](#fit-the-record-layout-index-beside-the-object-flags) and [snapshot specialization](#snapshot-concrete-records-through-their-preferred-layout)
- [Release relocation](#relocate-optimized-release-metadata-across-source-edits) and [inlining tradeoffs](#check-post-link-inlining-against-both-execution-engines)
- [Editor analysis](#compact-the-sdks-immutable-analysis-snapshot) and [check-only requests](#keep-a-weak-reference-to-the-last-linked-image-during-checks)

Work began on 2026-12-31 UTC at `2f7922e35393042e38a474cac93488682d007d3f`.
[V-532](https://linear.app/voyd-lang/issue/V-532) concerns the peak memory
of an SDK process alternating complete and incremental builds. The separate
editor project owns language server changes. Editor runs here check the
shared front end and runtime.

## Establish a comparable workload

- Built the checkout and reproduced both runtime objects, the compiler and
  the analyzer. The [frozen run](../selfhost-regression/README.md) stops in
  the allocation probe. The parser rejects `then:` in the original source
  at `e8e93759` following the language change in #790. Tracked in
  [V-545](https://linear.app/voyd-lang/issue/V-545). Kept the reference,
  thresholds and measurement settings unchanged. Used an additional local
  baseline with the entire compiler input fixed at the starting revision.
- Three preliminary compiler-only rounds on the M5 Ultra gave a median
  341.13 ms full build and 10.82 ms edit. Before post-link the median peak
  was 916,016 KiB with a median absolute deviation of 169,456 KiB. Keep
  individual process samples and compare more than one set of runs.
- One separate retained session used 99,197,256 bytes of V8 heap after a
  full build, a one-body edit and diagnostic collections. A Node heap
  snapshot attempt exited with signal 11. Use staged retention probes and
  instrumented allocation counts instead. Leave GC settings at their
  defaults in all timed and process-peak runs.
- In a disposable copy of the compiler, grouped the existing Wasm
  allocation sites by enclosing function. Counted 13,095,098 executions,
  matching the ordinary probe, and reproduced the original output digest.
  Leading sources included 1,732,806 mutable locations, 1,449,311 text
  spans, 943,844 collection rings and 800,035 snapshot work items.
  Counts alone omit the size of backing storage and object lifetimes.

## Share leaves of typed records directly

The snapshot walker built a vector and a pending item even for a record
whose only mutable fields were arrays. Mark known collection fields when
projecting the record. Keep the iterative work list for records, unknown
fields and optional payloads. Select this path only with a runtime that
accepts completed projections.

The first prototype removed 1.38 million constructions. Three alternating
short runs gave nearly unchanged times and a *higher* median peak (968 vs
886 MiB), so fewer constructions alone do not resolve V-532. Keep the
simpler record traversal for its deterministic savings and check process
memory again with the other changes. The integrated version executed
11,711,275 constructions, including 106,544 pending items. Rebuilt all
bootstrap products and exercised mixed collection and record snapshots
with and without optimization.

## Stream the public ABI and source map

Wrote the metadata and map into byte buffers in field order, escaping all
variable strings. Emit offset digits directly. Using the same byte buffer
approach to return standalone decimal strings added 40,454 constructions.
Interpolating a nonzero integer instead saved 21,209 over the first
streaming prototype. The integrated producer executed 10,915,030
constructions on the starting project, down 796,245 from the snapshot
change, and emitted the same Wasm bytes.

Compared this producer directly with the preceding stage on the conformance
manifest in debug and linked modes, plus two ABI and storage fixtures with
and without instrumentation. The 426 diagnostic results and all 78
successful outputs were identical. Bootstrap and the 44 emission tests
also passed.

## Read the source span of a buffer append

Like a byte read, the extend helper consumes the backing array, offset
and length immediately. Reuse immutable string spans there. Keep slice
checks, mutable buffer snapshotting and escaping conversions. The prototype
saved 46,532 constructions. The storage fixture checks both a nonzero
offset and an invalid UTF-8 boundary.

## Separate the retained graphs

With the original producer on the starting workload, compiled once in
a cached SDK and collected three times after returning to the event loop.
Each figure comes from a fresh process and a disposable producer that
drops the named roots immediately before returning the result. Every
variant still emitted the original digest.

| Roots removed cumulatively | V8 heap used, bytes |
| --- | ---: |
| None | 101,137,560 |
| Only parse cache | 99,350,184 |
| Emitted image | 96,579,120 |
| Also checked snapshot | 58,227,296 |
| Also resolved workspace | 55,847,784 |
| Also parse cache | 13,828,472 |
| Also runtime | 13,533,280 |

Removing only the checked snapshot left 62,921,432 bytes. Dropping the
parse cache before the workspace after removing the image and checked
snapshot left 56,511,064 bytes. The workspace and parse cache share most
of the syntax. A smaller parse cache alone will not release that graph.

## Restore the archived conditional syntax workload

Rebuilt the reference producer from `88c32a00` in an isolated checkout.
Its compiler, runtime objects and input hashes match V-524. Migrated
403 conditionals in the archived request at `e8e93759` and verified that
the same substitution on the three historical applications exactly
reproduces the current sources. Kept the original limits and checked every
one against a policy test. The historical [control and raw runs](../selfhost-regression/README.md#clause-syntax-migration)
pin the corrected hashes. The only remaining Voyd file using the old form
is the required syntax rejection case.

The original producer on the corrected source used 9,186,092 constructions,
1,227 fewer than on the earlier spelling. Median full compilation was
235.26 ms, peak 525,760 KiB before post-link. A first run overlapped
builds of other compiler variants. Separated the recorded control from
those builds. Even with identical producer hashes, V8 compilation and HTTP
timings can exceed limits. Keep these outcomes visible.

## Avoid address allocation on indexed array field writes

Reuse the typed field getter after evaluating both operands. A checked
store needs an address only if the array is shared. Preserve the bounds
check and snapshot nested values before testing the sharing flag. The
helper is selected by runtime symbol so older runtimes still work.

The fixed project dropped from 1,692,528 to 1,541,082 mutable locations
and from 10,868,498 to 10,717,911 total constructions. Tested all three
optimization levels including receiver replacement during evaluation,
reference and packed storage, shared snapshots and the original panic
span. All 30 collection tests and bootstrap passed.

## Keep unchanged instruction paths shared

Four recursive optimization and reachability passes prepared a mutable
record on every visit. Track rewritten children in an array local and
create a replacement node only on changed paths. This removes 338,980
locations and 339,653 total constructions. The exact project output hash,
426 diagnostic cases and 78 fixture binaries were unchanged. Bootstrap
including the analyzer and both runtime objects passed.

## Fold reads of literal module constants

The existing literal pass handled direct calls but passed a freshly
allocated argument vector to a lazy initializer even for a literal
constant. Reuse its proof for constant reads. Computed bodies and
instrumented builds retain the initializer, including its recursion
checks. Total constructions fell from 10,378,258 to 10,227,536.
The incremental test now edits a literal with direct and transitive
callers, checks the linked artifact and runs both versions. Compared
cached bytes and analysis with fresh builds.

The starting producer also finished three full rounds on the corrected
historical project. It needed 228.70 ms per full build and 7.50 ms per
edit. Peaks before post-link were 842,960, 814,144 and 839,008 KiB.
This is the smaller of the two frozen projects, with 8,997,077
constructions in the starting compiler.

## Mark reachability in the dense function table

Use an integer array indexed by the existing function slots. Mark entries
on insertion so a high fan-in graph cannot enqueue the same body many
times. Clear only the visited slots between capability scopes. Preserve
breadth-first order and the separate resolution of indirect routes.

This removed 184,054 constructions and gave a short median full build
of 326.13 ms vs 329.45 ms in three rotating processes. It preserved all
compared fixture bytes and the project digest. Stages, runtime objects
and analyzer reproduced. Clearing syntax at the end of a disposable
uncached producer reduced the median process peak in the same short test
from 1,049 to 948 MiB with wide variation. Investigate earlier release
of the syntax graph.

## Reuse verified metadata for unchanged custom sections

A one-body edit frequently changes code alone. The SDK spent about half
its edit time decoding and freezing the same 1,209,624-byte metadata
section again. Keep a weak reference to just the last module per memory
session. When both modules have exactly one ABI section, compare all the
bytes before sharing the deeply frozen result. A miss, including GC of
the old module, follows the original validation path. The ordinary
host reader still keys by module.

Three alternating processes of 50 edits with the same producer measured
10.33, 10.36 and 10.43 ms per edit before reuse, then 5.76, 5.72 and
5.77 ms with byte comparison. Comparing whole words followed by the last
zero to three bytes gave 5.40, 5.39 and 5.38 ms. Every timed edit reused
the metadata and checked the output digest. After 100 edits the retained
heap was 99,615,720 bytes. Tests cover malformed trailing bytes, duplicate
sections, a same-length change, freezing and distinct sessions. Host, SDK
and bootstrap integration suites passed.

## Integrate main through #804

Fetched and merged `9dc08a8b5b72172fb3beb873ec0c071177237772` in
`bcb03c22`, including the language server changes. Both a clean checkout
of main and this branch reproduced the compiler and both runtime
objects. The combined editor, SDK, host, regression and bootstrap checks
passed 146 tests.

The larger compiler on main includes the new front end, library features
and changes to effect and access analysis. Use its own sources as the
additional fixed project from here on. The clean producer on this project
took 433.42 ms per full build and 12.18 ms per edit. The three process
peaks were 1,045,968, 958,048 and 1,022,608 KiB, or 1,207,776, 1,116,112
and 1,198,192 KiB including post-link. The main producer executed
19,831,722 constructions, the merge 15,683,633. These are different
inputs from the preceding experiments.

## Keep single-use loads out of the syntax cache

Use the session entry with caching disabled for an uncached build,
check or inspection when available. Skip both reading and publishing
parsed trees for a one-shot request. Invalidate any earlier syntax index
when a raw client mixes modes. The legacy entry points and the editor
keep their parse reuse. Covered transitions through both closed and lazy
loads in the same compiler instance. Reproduced bootstrap and passed 126
SDK, project and integration checks.

On the starting project, four short rotating runs reduced the median
peak from 1,026.5 to 719 MiB. A further split to drop syntax before
emission measured 805.5 MiB and would add an intermediate type and two
more transfers, so omitted it. On the larger main project, three short
runs gave 1,132 vs 997 MiB, with full builds at 417.71 vs 417.57 ms.
These short runs compare the same SDK on both sides. They exclude
post-link and are separate from the regression gate.

## Separate dynamic calls from handler access analysis

On main an entire analysis could switch to computing private access
paths for every function as soon as one call used dynamic dispatch.
Only handlers consume those paths. A dispatch still uses its declared
row and all implementations. Seed the caller as well as following the
target edges. Without that seed a new regression case accepted a
forbidden `Clock` call through a helper when the only implementation
was pure. Both the original and the optimized producer reject it.

This reduced WasmGC constructions from 15,683,633 to 12,001,706 and
median full time from 418.82 to 360.06 ms in three rotating short runs.
Their median peaks were 1,004 and 936 MiB. A broader change to skip
some functions even when handlers are present was unnecessary for this
gain. Keep the conservative scope path. The two-mode comparison matched
536 diagnostic outcomes and all 84 successful binaries. The focused
effect and dispatch runs passed 298 tests, including the new case.

## Attribute retained memory on the merged project

Three fresh processes at `9dc08a8b` gave 433.42 ms full builds,
12.18 ms edits and median peaks of 1,022,608 / 1,198,192 KiB. The same
producer with the compatible frozen project gave 231.97 ms, 7.67 ms and
872,976 / 1,060,336 KiB. Keep these inputs separate in all comparisons.

A single incremental SDK session on main used 109.10 MB of heap after
one build and 107.48 MB after 200 alternating edits. The dispatch change
gave 107.44 MB at edit 200. Both reused 1,356 signatures and 1,775 bodies
and checked and emitted one body. In disposable stages only, after an
initial build remove roots before returning to JS, allow the stack to
unwind and collect three times. The numbers below are decimal MB of
**total** V8 heap used. Shared structures make differences nonadditive.

| Roots removed on main | MB |
| --- | ---: |
| None | 109.10 |
| Parse cache | 107.28 |
| Image | 104.18 |
| Checked snapshot | 68.27 |
| Both | 63.13 |
| Both and workspace | 60.63 |
| Both and parse cache | 61.31 |
| All four | 14.82 |
| All four and decoded runtime | 14.21 |

A second diagnostic at the dispatch change kept individual outputs in
isolation. Sources used 15.92 MB, declaration headers with placeholder
bodies 22.57 MB, declarations 58.72 MB, documents 60.55 MB, the resolved
graph 61.22 MB, checked functions 56.83 MB and analysis 57.35 MB. Graph
and analysis together used 95.26 MB. The declaration index alone used
17.28 MB. Dropping just one of the two paths to syntax saves very little.
Neither retained heap nor counts of constructed values predict peak RSS
reliably. For instance V8 traced a major collection from 743 to 208 MiB
in a separate alternating run.

## Index promotion candidates by local slot

Replace the hash table of possible local promotions with a dense vector
only in functions with places. Distinguish an uninitialized place, a
concrete type and a permanently disqualified slot. Forwarding an observer
call still works without the vector. Skip empty tag sets before boxing
a slot for a membership test.

The first vector prototype saved 427,016 constructions. Three alternating
short runs gave 356.62 vs 360.72 ms. Skipping empty tag sets saved
another 52,423 in isolation. The combined implementation executed
11,521,403 constructions. Compared with the dispatch change, all 538
diagnostic results and 84 successful binaries matched. The compiler and
conformance tests passed on V8.

## Prevent record order from deoptimizing unrelated code

While testing compact snapshots I added a constructor for checked IR in
a different field order. It never executes during the closed compile.
This changed the preferred typed layout. The output hash stayed constant
but the compiler executed 2,036,880 calls to box an i32 instead of
889,727. Choosing the old writer's order restored the original count.

Cover two layouts with consecutive checked casts. The second is the most
common additional field order for that field and lane. Mark both fields
writable when a setter needs them. The first prototype missed this and
Wasm validation caught an immutable field. Keep the ordinary fallback
for a shared record, host value and other orders. Initialization and
reflection retain the source order.

In three rotating trials the affected case improved from 421.84 to
364.47 ms. The original took 358.39 vs 358.42 ms. Its emitted module
grew by about 1 KiB. Added two-order read and write checks including
a snapshot, then reproduced both runtimes, the compiler and analyzer.
All 1,291 focused V8 tests passed.

## End the source-loading frame before linking

The older V-524 producer retained about 46 MiB on the frozen input. Its
edit took about 176 ms. The new producer retained around 83 MiB with
5 ms edits. Running each under both SDK generations pointed to the guest
cache and execution path. The older producer still took 173 ms with the
new SDK. Using the historic host on the new guest missed the newer
session entry and took 161 ms per edit.

Revisited releasing syntax early, this time probing live heap inside
the actual SDK entry. Added callbacks around direct calls in a disposable
module, collecting at those boundaries only for this experiment. Previously
a full uncached build on the main input still held 95.6 MB on entry to
assembly, 116.1 at emission and 124.1 when writing the artifact. The
declaration index needed the loaded graph afterwards. Moving the index
ahead of analysis and returning from the session's load frame before
assembly brought these measurements to 57.3, 77.8 and 85.7 MB. Preserve
the index and sources on both success and failure. Keep the previous
image for a local edit only.

Three alternating process pairs on the frozen project measured 875 vs
724 MiB peaks with 219.49 vs 219.77 ms full builds. On main the effect
on peak was small, 1,061 vs 1,050 MiB with 357.93 vs 360.35 ms full
builds. Timing and peak runs used default collection behavior. A
bootstrap and 18 focused SDK and project tests passed.

## Keep an executable across compatible checks

Added a local function to the pinned main project for a fallback test.
A literal moving from 63 to 64 changes the signed LEB width. It must
keep semantic reuse and trigger a full link. A subsequent same-width
edit must emit only one function. Compared every result with a fresh
compile. An unchanged check also caused the next compile to emit all
1,501 functions, twice measuring 117.3 ms.

Keep the image across compatible session checks and inspections, with
at most one original body per pending live slot. Preserve the earliest
body so a second check never compares against bytes it did not emit.
Compile after the unchanged check now took 5.82 and 5.89 ms, reusing
all 1,501 functions. The width change still forced a full link. Verified
multiple successive edits, reverse order, changed width, errors, debug
inspection, a further edit at compile time and byte parity in the shared
SDK integration fixture. Checks themselves emit nothing.

## Limit the original function queue

The dependency graph still includes every declaration origin, live
mapping and call edge. Store an original checked body only for a fixed
target eligible for replay or comparison by the local edit proof.
Use the same instruction predicate as the proof. An absent original
body falls back to normal dependency invalidation. Keep the separate
reachable program intact for a complete link or inspection.

After four edits retained heap dropped from 107.20 to 101.80 MB. After
200 it measured 102.12 MB and still checked and emitted one body. The
1,101-module editor graph deliberately uses many replayable functions.
Heap there was 499.75 MB after 15 edits, close to main's 499.21 MB.
Allow about 0.4 MB for the extra slot buffer at 99,000 bodies. The
large width-change probe matched fresh output with one body checked.
Bootstrap and 18 focused cache and analysis tests passed.

## Keep array capacity and writes on their storage paths

Emit the existing capacity check at the call site and construct the
packed or reference backing array directly in optimized code. Unsigned
and boolean values use the reference helpers and retain their dynamic
type tags on local and field writes. Checked source locations, array
and record snapshots, and the tag and bits of a u32 across both zero
and nonzero starting capacity.

Three alternating short runs gave 362.63 vs 360.53 ms full builds,
7.00 vs 7.15 ms edits and 1,016 vs 933 MiB peaks. Constructions fell
from 11,520,840 to 11,370,128. Rebuilt both runtimes and bootstrap.
All 1,294 focused tests passed. Among 538 diagnostic results and 84
successful compilations, the only binary changes were three optimized
runtime fixtures. Diagnostic output matched.

## Evaluate more compact cold bodies

Removing every cold checked body in a diagnostic build cut retained
heap to about 71 MB on main but would break complete links and
inspection. Tested lossless versions that keep children in preorder,
include argument counts and reconstruct the program on demand. Keeping
rare details in separate columns measured 79 MB. Keeping whole nodes
for the rare case measured 84 MB. A width change forced a full link
in about 141 and 130 ms respectively, up from about 117 ms. Local
edits were still fast and the large probe produced fresh output.

The first three rotating runs on main dropped the median peak from
1,018 to 864 and 872 MiB. The frozen input went the other direction,
from 710 to 807 and 814 MiB. Packing later, in smaller groups, or both
still measured 780–786 MiB there. Defer a new representation while
testing reductions in the working set for both inputs.

## Delay substring search tables

44,541 substring checks on the merged compiler came from overload and
receiver matching. Checking for a structural type marker first helped.
The more general fix is in the string library. Scan for the first
possible starting byte, try one match directly, then use KMP on the
suffix one byte later. Only that one partial match can be rescanned.
Allocate the failure table at its final size and share the byte search
between the string and slice overloads.

A V8 microbenchmark took 2.28 vs 15.82 ms for 300,000 misses, 5.39 vs
10.71 ms for 240,000 hits and 7.68 vs 11.76 ms for 10,000 overlapping
searches. The compiler executed 11,023,285 constructions, saving
346,843. Compared 465,465 pairs of short strings over two ASCII and
two multibyte characters against byte offsets from Node in each of
debug, optimized and release modes. The bundled sources, both runtime
objects and the compiler were rebuilt. All 45 library tests passed in
both modes, along with 1,294 compiler and conformance tests.

## Allocate bindings for viable receiver candidates

A counter at table construction attributed 53,867 of 105,230 calls to
a single entry in speculative overload resolution. Construct bindings
in the two branches that use them. Defer the missing decision for
ordinary single-winner calls, compare common type spellings without
slicing them and skip lookup of a trait bound when there is no trait.

The integrated compiler executed 10,662,972 constructions. Bootstrapped
again and verified 1,294 tests. All 538 diagnostics and 84 binaries
matched the string change. Full builds were close (355.51 vs 356.34 ms).
This pair had a higher peak (964 vs 1,043 MiB) and edits measured 6.92
vs 7.47 ms. Recheck these alongside the effect and lexer changes.

## Cut temporary work in effect evaluation

Construct the observed place once on a load. On a store preserve staged
places and supply an empty place directly for values. Reserve the slot
and operand counts that are already known. Skip path folding and row
processing when the result has no callable sources, and build field
paths only for actual sources. Keep the read and write observations on
arguments to calls, requests and dispatches.

On the main workload the change saved 341,787 constructions, reaching
10,321,185. Three rotating runs measured 354.59 vs 352.84 ms full
builds, 7.50 vs 7.03 ms edits and 1,088 vs 954 MiB peak. Frozen builds
were about even at 215.33 vs 215.69 ms and 713 vs 721 MiB. The compiler,
analyzer, runtimes, 1,294 tests and the two-mode parity probe all passed.

A shared table of ASCII token spellings saved 135,455 spans. Loading
that constant inside the loop added 135,589 empty argument vectors.
Hoisting it fixed the construction count but peak went up on both
inputs. Retain the ordinary source slices for now. Rebuilding only
changed paths during byte view lowering saved just 4,551 constructions
and did not justify the additional traversal bookkeeping.

## Reuse temporary source map targets across functions

On the 2,650,450-byte merged compiler output, the JS reader tagged
14,582 calls in 1,281 functions with temporary stubs. The reader can
reorder an expression within a body but cannot move it between owners.
Retain a per-caller mapping and reuse the nth stub of each signature.
The same module now needs 2,916 stubs. Keep the check for any remaining
reachable stubs and fail if an owner has no corresponding mark.

Three timing samples after two warmups measured 1,912 vs 1,879 ms
post-link. Reading took 116 vs 105 ms, restoring locations 31 vs 27
and pruning 54 vs 43. The release bytes matched on 49 programs
(6,971,321 bytes), including the compiler, successful conformance
fixtures, ABI, storage and benchmark programs. The latter fixtures
also matched in WAT. Reused the SDK fixture to exercise two nested
call pairs with different targets of the same signature, checking
both the returned value and all four overflow locations.

## Stress the release optimizer

Timing the individual Binaryen passes attributed about 847 ms to inlining,
530 ms to local simplification and 107 ms to vacuum. Inlining considered
12,266 calls to 1,055 generated record readers. Keeping these readers
out of line took the post-link median from 1,882 to 1,552 ms. Adding
the copy and read helpers took it to 1,179 ms. Release output shrank from
3,332,273 to 3,060,404 and 2,790,466 bytes. Compiler execution by itself
looked reasonable on both hosts.

Checked other programs before adopting either policy. Wasmtime bytecode
execution went from 2.10 to 2.24 and 2.40 ms. Keeping only reference
getters out of line gave 2.11 ms and a 1,629 ms post-link. A second
microbenchmark repeatedly read nested fields and arrays in a two
million iteration loop. The reference policy took Wasmtime from 28.31
to 40.33 ms and V8 from 11.12 to 11.31 ms. Sharing only getters with at
least eight callers took 37.71 and 11.94 ms. Excluding getters used
inside loops left just 751 calls eligible. Keep the existing inlining
policy. Simpler local passes also made the compiler binary 2–7% larger.

## Reject speculative runtime changes

- Replacing record cells written only through local field assignments
  saved 232,243 locations but added 21,776 IR rewrites. All 1,294 tests
  passed. Main builds took 352.27 vs 351.17 ms, edits 6.90 vs 7.25 ms
  and process peaks 942 vs 1,081 MiB. The frozen peak also rose.
- Filtering aggregate types by length and classifying known suspension
  operations early made little difference in full builds. Neither
  improved peak memory.
- Caching small boxes, empty tables or using Wasm i31 references saved
  constructions. Across three runs each the main workload took 351–355
  ms and the frozen one 213–216 ms. Peak memory moved in opposite
  directions on the two inputs. Leave the object and host representations
  unchanged.

## Relink edits across instruction and section boundaries

A one-byte growth in an integer literal used to re-emit 1,499 functions
on the current compiler workload. Verify relocated bytes, references,
slots, line starts and marked spans. Track shifted offsets and re-encode
the last source map only when needed. Include both length prefixes in
the new positions. Store offsets in a packed array next to immutable
spans. Holding onto per-mark records had added 1.24 MB to the heap.
The split form added 0.42 MB after 200 edits and saved 19,714
constructions during a full build.

The local 63 to 64 edit took 11–14 ms instead of about 117 ms and
re-emitted one function. Compared 864 complete binaries with fresh
builds on both optimization levels with and without instrumentation.
All matched. All 720 incremental changes reused unaffected bodies.
Separately constructed code sections of exactly 16,383 and 16,384
bytes in all four modes and alternated between them six times.
All 24 matched the fresh bytes. Bootstrap, the overlapping SDK session
test, 538 diagnostic and 84 binary comparisons passed.

Corrected the diagnostic tables above. The original probe used a
label containing the one-letter selector for dropping syntax. Reran
with the unmodified producers and retained the extra syntax-only
sample as a separate row. Timings and process peaks use a separate
harness with neither selectors nor forced collections.

## Retain directly editable bodies and pack the rest

Revisited the compact checked snapshot after the working set changes
and the linker work. The editor returns an empty pruned program. Leave
it alone. The first check or compile uses the original complete view.
The retained copy keeps editable functions directly available. Other
reachable bodies use preorder columns and one extra entry for each
instruction with additional metadata. Keep these placeholders private.
The ordinary linker and public inspection always get a complete view.

After 200 edits the merged input retained 84.66 MB versus 102.58 MB
before packing and 107.48 MB on main. Three short alternating trials
with the prototype gave peaks of 1,043 vs 976 MiB on main and 757 vs
696 MiB on the frozen input. Main builds measured 351.39 vs 354.86 ms,
edits 6.94 vs 7.23 ms. The denser layout that packed every optional
field individually also lowered the peaks in this run.

A fresh SDK check followed by a compile made the cost more visible.
After a warmup, four rotating samples gave 249 vs 261 ms to check
and 130 vs 143 ms to compile from the checked snapshot. The denser
layout took 255 and 157 ms. Prefer the simpler code. Three versions
of packing and the original all took about 6 ms to reinspect a
250-function program. A project with an earlier executable image still
takes the fast relink path.

Checked 311 projects twice against fresh inspections, including the
storage and ABI fixtures with and without instrumentation. All 42
successful programs reused checked bodies and emitted identical bytes.
The independent two-mode comparison matched 538 diagnostic results
and 84 binaries. Bootstrap, 1,294 tests and the SDK session test passed.
The latter now checks repeated inspection after a check, a local edit
and full emission with a packed body containing effects, named fields,
a wide unsigned literal and a floating point value.

## Keep the long edit diagnostic separate

Added a runner for forced collections at known checkpoints. It releases
each build result, compares its digest against independently compiled
versions and keeps the session live through the last collection. A final
measurement runs after returning from the session. On the merged input
and the same SDK, main measured 106.38 MB after 200 edits and 7.14 MB
after release. The compact cache measured 83.59 MB and 7.14 MB. Both
used 1.1 MB less at edit 200 than in single-checkpoint runs. Keep the
protocol fixed within each comparison.

On the runtime side, mutating an unshared ring on growth saved only
34,828 wrappers across the merged build. Most growth followed an empty
shared literal. Halving the minimum initial capacity added 46,218
constructions and increased the frozen median peak. Shortcuts for range
identity during equality and missing string keys in empty tables also
failed to help on both inputs.

## Pack object kinds and sharing flags

Both fields hold small nonnegative integers. Use i8 storage with
unsigned reads and keep full i32 indices and the same field order.
The assembler chooses the read opcode from the declared field type.
Record subtypes must exactly repeat this prefix. Version the private
object format as 3. The SDK validates the complete matched pair before
execution and still recognizes earlier compilers without the version
query. Bootstrap uses the pinned seed with its own format 2 objects
to produce the new compiler and runtime assembler. The public host ABI
and the pinned files are unchanged.

The prototype had the same construction count, reduced the estimated
field payload, and took retained heap down by 1.6 MB on main. Three
rotating short runs measured 353.83 vs 348.29 ms and 976 vs 896 MiB
on main. Frozen builds measured 215.41 vs 212.97 ms and 708 vs
553 MiB. Moving both byte fields adjacent gave no extra benefit.
On Wasmtime the original and two prototypes ran in 1,432, 1,438 and
1,435 ms. Each emitted exactly the bytes of the corresponding V8
compiler. These runs link each producer's matching runtime, so the
binaries differ across producers.

The pinned and local bootstraps reproduced the compiler, analyzer and
both runtime objects. All 20 self-host tests passed including the
historical compiler compiling and executing a record return, both mixed
directions failing validation and an invalid version rejected inside
the guest. All 1,294 compiler and conformance checks passed. The 311
repeated-inspection cases also matched.

## Stop the serialization timer at the end of assembly

An intermediate frozen regression run before the packed header change
reported 216.07 ms full builds and 586,672 / 799,696 KiB peaks. It also
flagged a serialization regression from 8.52 to 16.20 ms while the SDK
phase fell from 15.47 to 4.20 ms. Investigated the call sequence with
a second timestamp at the return from assembly. V-524 and merged main
both indexed declarations immediately afterwards. Releasing syntax
before lowering moved indexing earlier. The old timer now continued
past assembly through transfer back to JS until V8 compilation began.

Restore the previous attribution. Require exactly one return marker,
and charge transfer to the SDK. All samples, limits and baselines stay
unchanged. On the same instrumented calls, the old and corrected
serialization medians were both 8.00 ms on V-524 and both 8.31 ms on
main. On the latest producer they measured 18.22 vs 5.64 ms. The SDK
measured 6.38 vs 19.01 ms. The difference is still charged. Six policy
tests passed. Recheck the SDK cost directly.

## Reduce JS host overhead on large transfers

The next three frozen runs at the packed object header passed all
timing checks. The two memory checks still failed at 758,240 and
961,376 KiB. Separate traces of the matching alternating loop saw
547 and 752 MiB peaks. A major collection inside a full build retained
122.5 MiB in one trace. A collection between builds retained 75.7 MiB
in another. The next major collections started around 534 and 337 MiB
respectively.

On a 2,719,801-byte compiler, the private copy helper took 0.79 ms
per direction. Eight byte accesses per loop took 0.50 ms to write
and 0.49 ms to read. Sixteen and 32 had little further benefit.
Kept the private page and the same snapshot boundary. Round-tripped
nonzero-offset slices below and above 64 bytes, a full page, all
eight tail lengths and a slice crossing two pages.

Scanning the decoded metadata before freezing each container took
3.58 ms including JSON parsing, vs 4.02 ms before. Explicit indexed
loops took 3.57 ms. Key enumeration with own-property checks took
3.80 ms. Kept the original iteration and moved the freeze. Both
directions still copy byte values and all metadata containers are
frozen before publication. All 66 selected integration and JS host
tests passed.

## Share aggregate lowering paths

The aggregate pass already knows which functions contain a change.
It must still visit every expression in those functions to consume
the region stream in order. Track changes within each child and only
replace that argument when the subtree changed. Retain the slot
remapping and explicitly handle projected fields, expanded stores,
live values and constant reads. Append parameter and local types
directly when allocating a slot.

A shortcut for leaves alone *added* 10,506 constructions. The path
counter saved 127,816. Three alternating main runs gave 349.30 vs
345.59 ms and 937,440 vs 876,224 KiB. Directly allocating slots saved
a further 21,551 constructions. The merged workload now executes
10,152,104. All 1,294 compiler and conformance tests passed. The same
538 diagnostic results and 84 compiled binaries matched the earlier
producer.

## Reuse common scanner spellings

In disposable syntax prototypes, tested a file-local dictionary, a bounded
array indexed by endpoints and length, and an array with the earlier
ASCII table. Prototypes with a compact syntax cache measured 64.4,
64.9 and 64.6 MB of retained heap, down from 69.2 MB. The dictionary
does extra table work and still creates a temporary slice per token.
Comparing the input bytes directly against one candidate avoids the
slice on a hit. The cache lives only in the outer scan, skips short
restarts and retains the full comparison on every collision.

On the frozen input three rotations of the syntax prototype measured
213.29 ms without the table and 208.42 ms with byte comparisons. The
median process peak rose from 596,000 to 626,944 KiB in this comparison.
Recheck with the isolated scanner and the final set of changes.
The integrated scanner without any syntax archive saved 221,722
constructions on main, now 9,930,382. Both bootstrap stages and both
runtime objects reproduced. The 538 diagnostic results and 84 binaries
matched. The scanner test checked repeated, colliding ASCII and Unicode
spellings in both modes and the optimized local representation.

## Store large function bodies in preorder

Keep declarations and their headers in place. Represent a large
function body either as a tree or as preorder columns with a separate
row for annotations, labels and label spans. Never install a dummy
expression. Consumers must explicitly obtain an expression. A missing
body can be tested without expanding it. The editor frequently visits
syntax, so it keeps direct trees. This is an internal representation.
The public parser still projects the complete typed tree.

A first prototype used a sizing walk per function and packed before
discovering paths. Moving packing after path discovery lets that same
walk estimate the capacity. The estimate deliberately ignores children
of metadata, and the archive grows as needed. Packing only retained
workspaces reduced live memory between builds. Extending it to closed
builds reduced diagnostic live heap before checking from 60.9 to 47.4
MB on main. Preorder storage adds allocations when a body is expanded.
The minimum sizes 6, 16 and 40 measured 64.93, 65.08 and 65.74 MB
retained in a 21-call diagnostic. Use 16 to avoid overhead on small
bodies with little loss in memory savings.

After integrating the scanner and aggregate improvements, four
alternating processes on main measured medians of 338.60 vs 340.16 ms
full and 6.24 vs 6.33 ms edit, with 960,784 vs 849,384 KiB peaks.
On frozen sources the same comparison gave 210.12 vs 210.77 ms and
4.89 vs 4.81 ms, with 574,648 vs 608,160 KiB peaks. The change is
primarily for retained and simultaneously live data. Main construction
counts increased from 9,930,382 to 10,694,877. The 200-edit diagnostic
ended at 64.10 MB and 7.16 MB after release.

Rebuilt the compiler and analyzer and reproduced the runtime objects.
All 1,294 compiler and conformance tests and 93 language-server and
self-host tests passed. The checker fixture now compares the expanded
body to the direct parse before consuming it a second time. The parity
probe matched 538 diagnostics and 84 binaries. All 311 repeated
inspection cases including 42 successful links matched fresh sessions.
Width-changing edits still reproduced fresh code on both sides of a
two-byte section length boundary.

## Check memory after syntax packing

The three-process frozen gate at `31f27fb2` measured 6,963,787
constructions, 210.23 ms per full build, 4.68 ms per edit and peaks
of 625,696 / 819,808 KiB. Only the two process peaks exceeded the
historical limits. Matched the earlier root removal diagnostic on
the merged project. Each stage produced the same binary.

| Roots removed | Main, MB | Packed syntax, MB |
| --- | ---: | ---: |
| None | 109.10 | 66.81 |
| Image | 104.18 | 61.50 |
| Checked snapshot | 68.27 | 49.96 |
| Both | 63.13 | 44.43 |
| Both and workspace | 60.63 | 41.97 |
| Both and parse cache | 61.31 | 42.76 |
| All four | 14.82 | 14.97 |
| All four and decoded runtime | 14.21 | 14.36 |

V8 collection timing is still important. In five diagnostic frozen runs
tracing collection, the largest old-space collection began at about
325–448 MiB and retained 62–113 MiB. On the larger merged project those
numbers were 530–541 and 124–131 MiB in four runs.

Tried sharing just the immutable compiler module and its frozen ABI
graph across separate SDK sessions. Constructing both from one set of
in-memory inputs gave 503,312 vs 635,424 KiB on the frozen project.
Retaining the regular file reads and manifest verification gave
619,184 KiB with synchronous compilation and 618,968 KiB with async.
The larger project rose from 832,448 to 894,832 and 879,392 KiB
respectively. Leave the explicit loader alone. The ordinary packaged SDK
already shares its verified inputs.

## Test lower-cost probes and smaller caches

A length mask for aggregate types and an early return from repacking
an empty ring both gave small, inconsistent timing changes. Leave the
extra type filters and runtime branches out. Restricting syntax packing
to sessions with retained caches avoided 764,340 constructions in a cold
full build but raised the frozen peak from 616,656 to 663,232 KiB and
the full build from 208.57 to 215.91 ms.

Replacing stored syntax spans with start and end columns saved 1.20 MB
after 15 edits but required 138,336 extra constructions to restore the
positions. Storing only the optional fields of uncommon instructions
in the checked archive saved another 1.16 MB. Combined, the frozen peak
barely changed and the main peak rose from 819,056 to 835,520 KiB.
Main full builds went from 346.99 to 353.18 ms.

Tried reusing resolved paths and scanning once for union and intersection
markers in receiver types. The full prototype reduced 10,694,877
constructions to 10,556,290. It appeared promising on its own,
829,024 vs 743,168 KiB on main and 616,656 vs 516,976 KiB frozen.
Adding the same prototype after eliminating an unnecessary traversal
of the call graph raised the frozen median from 615,248 to 740,592 KiB.
Caching the markers in method symbols gave 728,576 KiB. The timing
difference on main was below a millisecond. These changes are excluded
from the next trials.

## Build the caller lists and detect indirect edges together

One search for an indirect edge through the general sequence interface
stepped an iterator 67,830 times on the merged project. A complete walk
is already necessary to build reverse adjacency. Record the flag there
and share the forward and reverse construction code. Keep component
analysis for indirect calls, including unknown targets.

The initial version reduced full builds on main from 340.25 to 333.71 ms
and frozen builds from 209.23 to 205.56 ms. Factoring both directions
into one loop measured 340.01 vs 335.50 and 209.98 vs 204.75 ms in
three fresh processes per producer on each input. Peaks were similar.
The integrated compiler executed 9,677,291 constructions on main, down
1,017,586. Both runtime objects, compiler and analyzer reproduced.
All 1,294 compiler and conformance tests passed. The comparison of the
factored loop against the prior compiler matched all 538 diagnostic
results and 84 binaries. All 311 repeated inspection programs matched,
including 42 complete links.

## Traverse concrete arrays without a dynamic cursor

The same iterator cost also affects ordinary code. Override the existing
`Sequence<T>` methods on arrays. Use the compiler's snapshot loop for
each, any, all, position and filter_map. Collecting an array can return
the current value with the usual copy-on-write semantics. Leave general
sequences and consuming iterators unchanged.

In a separate optimized program, create an array with capacity 50,000,
fill it with the integers 0 through 49,999, run the operation and check
its result. Time the whole call, including filling the array. Alternate
the producers, discard three warmups and use seven samples per guest.
V8 uses the public SDK and Wasmtime the native runner. Times are ms.

| Operation | V8 before | V8 after | Wasmtime before | Wasmtime after |
| --- | ---: | ---: | ---: | ---: |
| Last item matches any | 2.151 | 0.684 | 8.189 | 1.678 |
| All items match | 1.928 | 0.669 | 7.539 | 1.577 |
| Position of last item | 2.053 | 0.687 | 8.204 | 1.654 |
| Keep odd numbers with filter_map | 2.277 | 0.794 | 8.932 | 2.701 |
| Find last item, unchanged implementation | 0.473 | 0.478 | 1.623 | 1.635 |
| First item matches any | 0.068 | 0.084 | 0.166 | 0.166 |
| Collect and read size | 1.475 | 0.056 | 6.342 | 0.166 |

The constant cost dominates the first-item case. A second V8 trial
comparing three implementations measured 0.252 ms for each. On the
merged compiler workload this still saves 16,329 constructions after
the graph change. The compiler, analyzer and runtime objects reproduced.
The standard library passed 46 tests in both modes including new
short-circuit, empty and snapshot checks. All 1,294 compiler and
conformance tests passed. Compared 538 diagnostic results and 84
binaries. Fourteen binaries changed with standard library method
selection and locations. Their public exports, requirements, tests and
instrumentation flags matched. The repeated inspection probe passed
311 cases. A separate callback probe checked order across resumptions
through arrays and erased sequences, with and without instrumentation
in all three optimization modes.

## End emission before linking and serialization

The complete analyzed program and both lowered programs remained on
the caller stack until source map construction. Returning a delayed
link operation from emission alone reduced live heap at runtime linking
from 68.8 to 58.1 MB. Also ending the frame with the original program
reduced it to 22.8 MB. A prototype with this latter change measured
815,248 vs 674,672 KiB on main with 345.35 vs 344.59 ms full builds.

Make this an explicit phase boundary. The link inputs contain serialized
instructions, public signatures, table information and locations.
Functions have no body or local slots at that point. The public
projection still uses the complete checked program. Checks, diagnostics
and successful incremental relinks can return their existing results.
Attach the semantic diagnostics to the final result once.

Compared the call graph version with the combined standard library
and two-stage linker in ordinary SDK calls. In the separate collection
diagnostic, live heap on entry to runtime linking fell from 68.8 to
21.5 MB on main with no cache and from 101.7 to 63.8 MB with a cache.
At the source map it fell from 76.4 to 29.3 MB and 109.3 to 71.6 MB.
In three alternating processes, the frozen peak was 619,056 vs
540,096 KiB, main 825,184 vs 809,216 KiB. Full builds were 205.22 vs
208.95 ms frozen and 335.03 vs 329.80 ms main. The final grouped index
and headers cost 1,491 additional constructions on main.

Bootstrap, 1,294 compiler and conformance tests, and 70 self-host and
SDK tests passed. Extended the SDK warning check to follow a check-only
call with an invalid export and verify that the emission error still
appears first. Matched all 538 diagnostics, 84 binaries and 311 repeated
inspections with the previous stage. The split also passed 54 suspending
callback runs. All 864 local edit results and the section boundary
cases matched the outputs from fresh builds.

## Compare checkpoints after linking

At `36c69763`, both default gates passed on the first round. The
compiler-only run measured 551,120 / 733,472 KiB and the complete run
529,088 / 711,040 KiB. The second run passed all 32 checks. Repeated
both fixed inputs in three fresh processes independent of those gates.

| Input | Full, ms | Edit, ms | SDK post-link, ms | Peak, KiB | With post-link, KiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Frozen, main compiler | 231.97 | 7.67 | 1353.47 | 872,976 | 1,060,336 |
| Frozen, two-stage link | 209.14 | 4.77 | 1356.40 | 543,968 | 740,112 |
| Main, main compiler | 433.42 | 12.18 | 1891.68 | 1,022,608 | 1,198,192 |
| Main, two-stage link | 333.68 | 6.59 | 1872.37 | 668,576 | 867,472 |

The main input had 9,662,453 constructions, down from 19,831,722.
Despite the end-to-end improvement, the resolve phase rose from
15.91 to 17.49 ms. Path discovery now includes packing large
declarations. A separate 200-edit session on main ended at 64.09 MB
of used heap, falling to 7.14 MB after release. On the 1,101-module
editor project the 15-edit session ended at 479.14 MB, down from
499.21 MB. The separate five-edit run measured a median of 24.70 ms
after an edit, 0.228 ms for hover and 2,648 MiB peak.

## Attribute backing arrays to their callers

In a disposable stage, inserted a caller number before each direct
array mutation and a JS probe on each allocation inside the repack
helper. Compared with the first transition to shared on large
arrays. The unmodified and probed stages emitted the same module.
A narrower package-root helper left the counts unchanged. Reading
overloads when registering declarations, type inference probes for
peer expressions and candidate viability checks account for many
of the large detachments.

Precomputing a numeric fallback before every trial saved 1.52 MB
of estimated payload but required scanning a whole group for each
successful call. Avoid quadratic work on arrays of calls. A static
set of well-known snapshot observers also made little difference.
Kept both out of the compiler.

Fewer allocations do not by themselves imply a lower process peak.
With three improvements together, three separate frozen collection
traces reached about 288 MiB just before an old-space collection
and 107–108 MiB after it. At the two-stage link checkpoint this
collection reached 274–277 MiB and retained 65–67 MiB. The next
cycle grew to about 440 vs 290 MiB. Compare exact process runs on
both inputs and repeat for the final combination.

## Compiler request transfers

On the merged compiler input, a 250-edit loop on the two-stage
linker took 5.64 ms at the median. Temporary host changes on
120 edits isolated unchanged string uploads (5.40 to 4.24 ms)
and repeated runtime bytes (3.87 ms combined). The implementation
ran 600 edits at 4.00 ms median, 8.15 ms p95 and 834 MiB peak.
Each version produced one stable digest and all 600 reused the
validated artifact. Later probes include the cost of copying
the output and the timing of full collections.

Keep one weak batch per leased compiler machine. Check exact
string content and compare the complete visible bytes of runtime
inputs against a private copy. A weak reverse lookup can recover
the original JS string when a checked file returns from an older
snapshot. File reads, decoding, grants, concurrency and the rule
for discarding a failed machine stay in place. No cache is used
for arbitrary programs. Added coverage for mutation, slices,
lossy encoding, BOMs, multibyte text and separate machines.

## Bound byte transfers and avoid copying fresh output twice

The JS host can request one page of bytes at a time through an
optional runtime export. It still accepts whole snapshots or
individual bytes from older modules. The range check uses the
visible length before adding a slice offset. The host gives each
projected Bytes field a fresh JS array and copies ordinary host
views at the data boundary as before. Wasmtime keeps using its
bulk slice copy. Both loaders distinguish a public entry with the
old unreserved name. A module defining that exact entry returned
42 on both hosts from both compiler stages. A 190,077-byte echo
matched on JS, and nested slices, bounds checks, mutations,
duplicate fields and partial pages passed the focused suites.

Two 600-edit runs on the merged input with direct Bytes projection
but whole snapshots peaked at 848 and 878 MiB. The bounded version
peaked at 467 and 425 MiB. Medians improved from 3.85–3.91 ms
to 3.43 ms. The p95 rose from 4.23–5.16 ms to 6.07–6.14 ms
in those runs, with more frequent collections. Keeping a page
between calls did little. Three alternating full and edit
processes had similar full times and peaks. Median edits went
from 4.26 to 3.85 ms on the frozen graph and from 5.34 to
4.92 ms on the merged graph. The optional function increases
many output modules by about 80 bytes. The 538 diagnostics
comparisons and the public contracts of 84 binaries matched.

## Keep uploads available while the guest retains them

A CPU profile of 300 edits attributed about 14% of samples to text
equality. Two thirds came from workspace sources and one third
from the runtime. Even when the guest still retained its inputs,
a single collected batch could force replacements and repeated
byte comparisons for the rest of a session.

Use one weak reference per large input in the last request.
Request order selects a candidate. Its original contents must
match in full before reuse. Values remain local to the leased
machine. In a separate probe forcing collection every eighth edit,
the median went from 3.60–3.64 ms to 3.00–3.01 ms. Two ordinary
600-edit runs gave medians of 2.87 and 2.89 ms with p95 of
5.76 and 5.70 ms. The prior batch had varied from 2.88 to
3.46 ms depending on when it was collected. Reordering types
or changing a source without changing its length passed.

Also tested retaining a weak or strong reference to the previous
metadata section to avoid one custom section extraction per edit.
p95 improved to 3.64–3.89 ms but process peak rose to 755–842 MiB
from 469 MiB. Leave the section comparison as it was.

## Move fresh conditional results

A conditional produces an independent value if both alternatives
do. The previous unconditional snapshot forced a second allocation
when adding the first child to a newly reserved syntax array.
With just this change the merged input fell from 9,662,511 to
9,492,991 constructions. The test checks both branch orders when
one branch still aliases an array, checks the emitted copy sites
and runs both paths. It failed in all three modes on the previous
stage and passed on the revised one. Three comparable frozen runs
gave 524,544 vs 521,360 KiB and 202.59 vs 204.03 ms.

Together with the two name resolution experiments below, all
1,297 compiler and conformance tests passed. Both runtime objects,
the compiler and the analyzer reproduced. Of 84 program builds,
six binaries changed. All public entries, tests, requirements,
diagnostics and instrumentation settings matched. Compared 311
programs with fresh and cached inspections.

## Pass primitive offsets through archive readers

Two fields in the syntax reader accounted for 149,192 boxed
integers per full build. Advancing a field of a mutable record
also needs an update through a field location. Use two integer
parameters for the node and detail offsets in both syntax and
checked-body restoration. The combined compiler saved 298,384
constructions on the merged input. Advancing primitive offsets
keeps the preorder format and final length assertions intact.

Also pass the metadata byte buffer once per row to the writer.
Previously each word took a fresh field location, even though all
words go to the same buffer. This saved 35,277 more constructions.
Both changes emitted the same merged program bytes as the previous
stage. Together with the name resolution changes, 84 binary
comparisons matched exactly and all 538 diagnostic comparisons,
311 inspection checks, 432 resized edits and 24 code-size boundary
checks passed.

## Avoid redundant work during name and overload resolution

Reuse the overload list when publishing its next declaration.
Each publication follows an append of a new index. Imports retain
the separate duplicate check. Build the public key once and pass
the already-checked spelling through resolution. Defer the search
for union and intersection markers until there is an actual bound
or an argument other than self. A custom byte scanner for the
markers reduced the count another 32,442 but had no consistent
timing benefit.

On their own, the conditional, overload and public-key changes
each stayed near 509,000–528,000 KiB in three frozen processes.
Together the median rose to 710,048 KiB even as constructions fell.
Traces showed a major collection ending with 111–112 MiB live
instead of about 63 MiB, followed by a longer interval before
the next collection. Separating the archive counters and reusing
the row destination brought the median of two further frozen
pairs to 549,128 then 531,608 KiB. The combined input on main now
uses 9,064,772 constructions. The two versions of declaration
publication produced identical bytes in all 84 program builds.

## Specialize dictionary and set probes

For integer and string lookups, pass the key in its original Wasm
lane. Check the actual key type in the table before taking the fast
path. The emitter keeps the dynamic path for other keys and older
runtime objects. Hash normalization, collision handling and probing
order agree with insertion, including a zero hash. Hoist the hashes
array and mask out of the loop. The merged input now constructs
8,954,542 objects. All 538 diagnostics and 84 program interfaces
matched, with 28 changed binaries. Both bootstrap runtimes, 311
inspection checks and the collection tests passed.

A loop of 262,144 queries over 256 keys including misses took the
following median times in ms. V8 integer lookups went from 1.773
to 0.900, string lookups from 6.577 to 5.305 and empty lookups from
2.521 to 0.344. Wasmtime measured 4.880 to 2.423, 16.010 to 14.579
and 7.525 to 1.663 respectively. Release integer lookups fell from
1.619 to 1.037 on V8 and 3.172 to 1.898 on Wasmtime. The native
build of the compiler input changed little at 1,538 to 1,532 ms.

Across three alternating runs frozen full builds moved from 200.61 to
197.25 ms and edits from 3.03 to 2.99 ms. Peak RSS moved from 538,624
to 533,984 KiB. On the merged input the timings moved from 332.75
to 318.77 ms and 4.06 to 3.80 ms. The peak rose from 641,872 to
801,616 KiB. Two further runs of the same candidate peaked at
655,840 and 649,664 KiB. In three traces the 780 MiB process kept
131 MiB after the fourth measured edit while the 639 and 641 MiB
processes kept 87 and 88 MiB at the corresponding collection.
The timing of that collection changed the subsequent interval.

### Other measurements

- Leaving headroom on oversized buffer appends saved one copy of
  a 2.37 MB section during final assembly. With a 256 KiB prefix,
  1 MiB append, snapshot and 80 KiB suffix, V8 improved from 1.59 to
  0.92 ms and Wasmtime from 0.137 to 0.102 ms. Over two pairs on
  the merged compiler input peak RSS increased by 19,000 to 29,000
  KiB and the frozen timing changed by less than 1 ms. Kept the
  existing growth rule pending a way to bound the extra space.
- Three changes to generated record getters took 1,922 ms for a
  block result, 1,858 ms for a branch on failed cast and 1,869 ms
  for a test and cast, against 1,865 ms for release post-link.
  The test and cast increased repeated field reads from 11.11 to
  15.86 ms on V8 and 27.81 to 36.05 ms on Wasmtime. The failed-cast
  form saved 22 KB in the release module but slowed the two V8 field
  loops. Kept the current getters.

## Remove repeated work on integer rows

Caller probes identified 214,432 integer boxes in metadata hashing,
comparison and trimming. Find the last nonzero column before calling
truncate once. Follow the packed integer backing arrays in the
structural key walk after checking shape, length and user-defined
witnesses. Mix each integer in the same order, including a deque's
logical head. Either operand can force the general walk if it has
boxed storage.

Truncation alone saved 304,739 constructions. The packed walk saved
another 200,085, bringing the total to 8,449,718. Three paired
processes on the merged input measured 317.86 to 321.43 ms full,
3.80 to 3.66 ms edit, and 800,640 to 644,672 KiB peak. The frozen
medians were 200.11 to 199.90 ms, 2.90 to 3.15 ms, and 522,272
to 542,160 KiB. The main benefit outside compilation was on programs
using structural keys. A six-integer query over 256 rows with one
miss in four and a separate comparison of equal 128-integer arrays
each ran 16,384 times. Times below are medians in ms.

| Engine | Optimization | Row lookup before → after | Equality before → after |
| --- | --- | --- | --- |
| V8 | voyd | 2.197 → 0.650 | 22.465 → 2.443 |
| V8 | release | 2.206 → 0.664 | 22.937 → 2.556 |
| Wasmtime | voyd | 13.422 → 2.373 | 109.797 → 8.292 |
| Wasmtime | release | 8.294 → 1.315 | 57.009 → 6.127 |

The collection fixture now checks nested keys, negative integers
and a host-supplied array. Both bootstrap runtimes, 1,303 compiler
and conformance tests, 77 SDK and host tests, 538 diagnostics, 84
interface comparisons, 311 inspection checks, 432 resized edits and
24 boundary tests passed.

## Release the source graph before reachability

Verification produces a private semantic result. The SDK can now
return from loading and checking before selecting exported functions.
The editor still needs the checked queue and a cached session also
needs its dependency and replay data. An uncached check only needs the
public interface, diagnostics and module index. It skips shape linking
and reachability after computing warnings. The phase probe counts both
verification and selection as semantics.

On main, the forced-collection diagnostic measured 54.1 MB entering
reachability and 59.1 MB leaving it, down from 76.9 and 81.8 MB.
The frozen equivalents fell from 58.5 and 61.8 to 42.2 and 45.6 MB.
In an initial variant the frame running the optimizer held the
unpruned input too. Introducing a separate selection frame eliminated
the extra 5.2 MB. The original checked and lowered bodies still
overlap during emission.

Eleven alternating uncached checks of each input gave the same
analysis. Frozen checks measured 145.76 to 140.42 ms, main 214.99 to
212.79 ms. Three processes per compiler on the merged input measured
315.96 to 317.27 ms for full builds, 3.78 to 3.70 ms for edits and
642,448 to 645,616 KiB peak RSS. Two more traces measured 618 and
620 MiB. The 84 compiled modules were byte-identical. All 538
diagnostic comparisons, 311 fresh and cached checks and inspections,
1,303 compiler and conformance tests and 77 SDK and host tests passed.

## End optimization before generating Wasm

An SDK request can suspend to read a source. A caller that keeps the
input in a local or as an intermediate argument may retain it until
the continuation returns. Split optimization, emission and assembly
into separate calls with distinct result types. Only cost reporting
needs the original unoptimized program during emission. Capture the
function count before optimization for full cached builds. Publish the
count on successful emission, or discard the snapshot and preserve the
check counts on a diagnostic. Keep the relink and check-only accounting
on their original paths.

Live heap on entry to suspension planning fell from 61.6 to 53.3 MB
on main and from 47.8 to 41.6 MB on the frozen workload. At instruction
emission the main figures were 65.8 and 57.7 MB. Holding the optimizer
input as an argument in the same suspending frame eliminated these
savings. On the full frozen run the median increased from 197.7 to
203.8 ms over four pairs, with edits dropping from 3.17 to 3.01 ms
and peak RSS from 572,240 to 527,416 KiB. In eleven alternating
in-process full builds the three stages were within 2.1 ms of each
other. On main, five pairs measured 316.89 to 313.79 ms full and
3.88 to 3.76 ms edit. The median peaks were 783,552 and 636,464 KiB.
An earlier three-pair sample had those peaks in the opposite order,
645,616 and 894,800 KiB.

Rebuilt from the seed. All 84 modules and 538 diagnostic sets matched
the selection checkpoint. The 311 inspection and check comparisons,
432 resized edits, 24 boundary checks, 54 resumption checks and
compiler, conformance, SDK and host tests passed.

## Pack boolean arrays

Generate array readers, writers and generic slot conversions from the
same list of packed element types. A boolean travels as 0 or 1 in an
i32 lane. In an optimized array or fixed array it occupies one byte.
The host can still supply boxed vectors and observe the original bool
tag on each item. Older runtime objects select the reference path.
The dynamic scalar write regression now exercises u32 through both
a local and a field. The additional boolean case covers storage growth,
shared writes, mixed storage and host tags.

The merged build saved 69,129 constructions, reaching 8,380,608.
Three alternating pairs measured 316.70 to 314.62 ms full and 3.75
to 3.62 ms edit. The frozen run measured 198.58 to 200.33 ms full
and 3.18 to 3.00 ms edit. Peak RSS was 900,960 to 668,576 KiB on
main and 621,440 to 627,232 KiB frozen.

Filling 262,144 flags, taking a snapshot, toggling all elements and
reading both versions took 9.36 to 2.43 ms on V8 and 13.50 to 5.64 ms
on Wasmtime. With release passes this measured 8.46 to 2.53 ms and
8.57 to 3.09 ms. A separate growing and popping loop measured 2.63
to 2.48 and 8.96 to 2.92 ms respectively before release passes.

The generic helpers affect programs using numeric arrays as well.
79 of 84 modules changed. The interfaces and all 538 diagnostics
matched. Verified 311 cached and uncached inspections, the compiler
and analyzer bootstrap, both runtimes, 1,306 compiler and conformance
tests and 77 SDK and host tests. Also ran the current collection
fixture with and without instrumentation at all three optimization
levels using the current runtime and two earlier runtime objects.

## Avoid traversing bodies when no key warning is possible

Constant hash warnings require a selected equality witness with no
hash witness. Scan the type table once and skip the recursive walk
when all types rule it out. Otherwise keep the first-use diagnostic
order across all functions, including nested structural keys.

On the merged input the probe removed 42,463 constructions and about
1.47 MB of estimated payload. In eleven rotations, uncached builds
took 312.53 vs 320.79 ms. The SDK test checked the warning, span,
execution, uncached check and later emission error. Both bootstrap
stages agreed and 538 diagnostic cases and 84 binaries matched.

## Page the semantic work queue

An overload trial or numeric fallback takes a value snapshot of the
World. The next edit to a target or its body used to copy the entire
queue and publish all of its children as shared. Keep pages of 32
entries, one writable current page and a table of prior pages. Store
the specialization parent on each target. Only the backend needs a
flat array of functions. The compiler still uses dense, stable IDs.

A first version copied a page on every write. At 4,000 plain arithmetic
functions this cost 63 vs 58 ms. Keeping the current page writable
helped. With that change, eleven uncached checks after three warmups
on each generated input gave these medians in ms against `f14ee576`.
Each row was checked in alternating order with identical diagnostics
and binary. All public functions took x of type i32 and returned i32.
The array example used two calls to an identity function, then read
the first element. The overload example called choose(1) with i32
and f64 parameter alternatives.

| Bodies | Work | Contiguous | Paged |
| ---: | --- | ---: | ---: |
| 2,000 | x + 1 | 26.03 | 26.74 |
| 2,000 | Array | 74.83 | 52.13 |
| 4,000 | x + 1 | 56.38 | 60.01 |
| 4,000 | Array | 195.92 | 111.13 |
| 4,000 | Overload | 152.97 | 71.73 |
| 8,000 | x + 1 | 159.65 | 159.20 |
| 8,000 | Array | 603.35 | 269.48 |
| 8,000 | Overload | 514.07 | 180.51 |

There is still an extra lookup for unambiguous code. A fork that
modifies many different pages may still copy the page table. On the
merged compiler workload estimated payload fell from 313.20 to 307.70
MB while constructions rose from 8,338,145 to 8,380,937. In five
paired cached sessions first builds went from 355 to 336 ms, first
checks from 231 to 238 ms and builds after checking from 111 to 115
ms. The regression exercises a generic specialization before an
inferred body on a later page, then edits the body and verifies
reuse, execution and parity with clean builds. Matched all 538
diagnostic comparisons, 84 binaries and 311 inspection comparisons.

## Stream relocated code into the final Wasm module

Relocation changes function indices and preserves operand widths. Use
the original byte counts for both individual bodies and the whole
program. Write each directly into its enclosing vector and reuse one
mutable LEB cursor for the calls in a body. This removes the relocated
program buffer and the subsequent concatenated section. Reuse the
same routine for incremental links.

The merged binary stayed identical. Constructions fell by 128,096 to
8,252,841 and estimated payload fell 6.94 MB. An alternative returning
an index and end offset as a record saved only 696 more constructions.
Three early pairs on frozen input took 196.25 vs 196.00 ms with median
peaks of 500,928 and 510,576 KiB. On the merged input the corresponding
times were 313.25 and 313.58 ms with peaks of 864,992 and 876,720 KiB.
The direct emitter now counts down the width from the original span.
In a further 150 consecutive edits on each input, medians were 2.06
vs 2.07 ms and 2.92 vs 2.90 ms. Matched 864 clean and cached builds,
24 section length boundary edits, 538 diagnostics, 84 binaries and
311 repeated inspections.

The previous runtime timer included program relocation inside the
linker. Keep charging the same work to runtime after moving the call.
The new stage spent 0.85 ms in that call on the frozen input, 6.42 ms
in runtime overall and 4.63 ms in serialization. Charging relocation to
serialization instead would give 5.46 ms. Both are below the original
budget. The unmodified older stages never enter the split timer and
measured 8.02 ms for serialization on the historical compiler and
8.23 ms on merged main.

## Write detached array fields through the parent

On a shared write or growth, the array helper already has the parent
location and field key. Allow the repack to return a replacement and
call the existing field writer directly before storing the item. This
removes one short-lived field location per slow write. Receiver and
argument evaluation, copy-on-write and bounds checks stay in order.

The merged build removed 81,352 constructions. A loop of 262,144
integer field writes after saving a snapshot took 2.86 to 2.54 ms on
V8 and 15.84 to 14.86 ms on Wasmtime. Growing string array fields with
a snapshot between appends took 9.94 to 8.50 ms and 31.45 to 30.25 ms.
Release timings improved on both hosts. Eleven full builds measured
314.08 vs 313.06 ms. Checks of 45 collection cases include the concrete
write and append helpers, replacement during argument evaluation,
nested rows, saved snapshots and traps. Matched 538 diagnostics and
the surface of all 84 binaries. Four binaries gained 4 to 8 bytes.

## Consume checked byte slices without allocating a view

For an immediate append, keep the checked owner, start and count on
the Wasm stack. Both entry points share the generator for logical bounds
and UTF-8 checks. Preserve the slice location and use the ordinary
view helper with runtimes lacking either new helper. Share the capacity
check in the generator too. An extra runtime call on every ordinary
append had cost about 14% on Wasmtime. Calling a validator for every
read-only slice then raised a separate read loop from 3.57 to 4.03 ms.
The final version emits the checks at both entry points.

Medians in ms over 262,144 operations against the field write change,
using the same module containing all paths on each host.

| Operation | V8 | V8 new | Wasmtime | Wasmtime new | Wasmtime release | Wasmtime release new |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Nested byte slice | 0.779 | 0.562 | 5.003 | 2.958 | 3.141 | 2.054 |
| UTF-8 slice | 1.584 | 1.387 | 5.978 | 3.941 | 3.419 | 2.527 |
| Whole bytes | 1.020 | 1.019 | 2.479 | 2.086 | 1.718 | 1.550 |
| Push | 0.409 | 0.403 | 1.116 | 0.908 | 1.212 | 0.905 |
| Read-only slice | 0.202 | 0.201 | 3.566 | 3.536 | 1.633 | 1.609 |

The merged compiler input took 315.73 vs 314.13 ms over ten rotations.
It used 8,107,163 constructions, down 64,326. The release ray program
shrunk six bytes and both other release sizes stayed fixed. Checked
overlapping storage, both ends of a UTF-8 slice, empty and invalid
ranges and the original panic sites. Four earlier runtime pairs
reproduced the same nested slice binary in all three modes with and
without instrumentation. Reproduced stage 3, both runtimes and the
analyzer. Passed 1,309 compiler and conformance tests and 77 host and
SDK tests. Matched 538 diagnostic cases, the public surfaces of 84
binaries and 311 inspections.

## Omit scalar vector conversion when no type needs it

Exporting host value helpers kept all the packed unpackers live even
for programs handling only bytes. An experiment with two additional
element types increased the ray program to 16,722 bytes, over its 2%
limit. Both slots.adopt and slots.forType choose storage only through
the metadata element column. When it is empty, link the reference
implementations with identical signatures. Leave private optimized
constructors and the general load, copy and write paths alone.

This alone reduced ray from 16,490 to 15,987 bytes and requests from
56,324 to 55,637. The bytecode program stayed at 47,905. Matched 538
diagnostics and all 84 public surfaces. Sixty binaries shrank by 500
to 600 bytes each. All 50 emission checks passed, including a host
vector round trip on the instrumented ABI with no packed entries.

## Pack unsigned arrays and more private wrappers

A second final array type with i32 elements would be indistinguishable
from signed storage to WasmGC. Use an open type with no parent for
unsigned lanes. The two heap types stay distinct without a per-array
discriminator, and generic reads know how to rebox the high bit.
Check for the helpers in the selected runtime before specializing
either scalar storage or private one-field wrappers. The existing
flow analysis keeps escaping wrappers boxed.

Medians in ms for 262,144 items after warmup, 11 V8 and nine Wasmtime
samples. The u32 loop pushes ascending words, snapshots, overwrites
with their complements and verifies every pair. The u64 loop grows
the array then pops high-bit values. The signed control uses the same
snapshot pattern.

| Engine | Mode | u32 before → after | u64 before → after | i32 control |
| --- | --- | --- | --- | --- |
| V8 | Voyd | 8.98 → 3.36 | 2.36 → 2.43 | 1.91 → 2.10 |
| V8 | release | 8.07 → 2.52 | 2.59 → 2.18 | 1.83 → 1.64 |
| Wasmtime | Voyd | 13.57 → 6.40 | 7.66 → 3.04 | 5.55 → 5.57 |
| Wasmtime | release | 8.33 → 3.79 | 5.38 → 2.17 | 3.13 → 3.13 |

For private bool, u32 and u64 wrappers the additional change took
1.40 to 0.91, 8.93 to 2.93 and 6.19 to 2.92 ms on V8. Wasmtime took
2.81 to 2.07, 10.91 to 6.67 and 11.09 to 6.76 ms. The word loops
increment and compare against a snapshot. The boolean loop counts
alternating flags.

Across four process pairs the scalar change measured 192.46 to
193.55 ms and 520,280 to 532,288 KiB on the frozen input, 312.69 to
310.94 ms and 637,512 to 619,128 KiB on main. With both changes the
release programs measured 48,357, 16,056 and 55,900 bytes. The main
compiler workload added 359 constructions. Reproduced bootstrap,
passed 1,312 compiler and conformance tests and 77 SDK and host
tests. Matched 538 diagnostic cases, 84 public interfaces and 311
inspections. Checked signed and unsigned tags on V8 and Wasmtime in
all three modes with and without instrumentation. Also checked the
fallback with three older runtime pairs on V8.

## Cache empty records at the boxed boundary

Avoiding a dummy IR node with an explicit Optional revealed a separate
cost. Each None initializer built an empty argument vector, a key
vector, a record and its header. Even empty members of mixed unions
can use the existing tag cache if the metadata has a type entry. Keep
the general constructor for undeclared types. Misses produced inside
the runtime have one known token. Store that value separately so a
lookup needs neither a type-table entry nor a table-sized allocation.

On main the constructor change removed 447,142 constructions. In three
process pairs the median full build measured 311.00 to 310.10 ms, the
edit 3.82 to 3.65 ms and peak RSS 625,568 to 623,216 KiB. The frozen
input measured 196.87 to 192.94 ms, 3.56 to 2.77 ms and 527,056 to
517,360 KiB. Caching the runtime miss brought main down to 7,644,029
constructions and 290.88 MB estimated payload. A trial routing all
runtime unit values through a bounds check and type table saved seven
more constructions but added 132 and 163 bytes to two release programs
and ran more slowly. The single cached miss left all three sizes fixed.

Medians in ms on 262,144 items, 11 V8 and nine Wasmtime samples. Mixed
builds a vector alternating two empty variants of a union with a third
data-bearing variant. Missing indexes an empty array. Optional stores
alternating None and Some integers. Each loop counts matches.

| Engine | Mode | Mixed before → after | Missing before → after | Optional before → after |
| --- | --- | --- | --- | --- |
| V8 | Voyd | 8.15 → 1.78 | 1.13 → 0.43 | 3.94 → 2.28 |
| V8 | release | 8.03 → 0.82 | 1.36 → 0.77 | 4.61 → 1.97 |
| Wasmtime | Voyd | 6.29 → 2.67 | 4.47 → 2.46 | 7.93 → 4.64 |
| Wasmtime | release | 3.89 → 2.44 | 2.49 → 1.47 | 5.24 → 3.06 |

Reproduced both runtimes and the compiler. Passed 1,312 compiler and
conformance tests and 77 SDK and host tests. Matched 538 diagnostic
cases, 84 public surfaces and 311 inspections. Verified 480 edits and
24 section width cases. The storage fixture also passed on three
older runtime pairs in all three modes with and without instrumentation.

## Avoid empty argument vectors on reads of lazy constants

A constant has no arguments. Pass the initializer's already interned
function token directly and keep its original site for diagnostics.
Only the first read needs a vector. Its length is zero, so it can also
act as the in-progress marker until the guard publishes the value or
clears the slot during unwind. Keep the operation entry point for
older producers and the general lowering for older runtimes.

In 262,144 reads of an array constant V8 took 0.76 to 0.44 ms, or
0.77 to 0.47 after release passes. Wasmtime took 3.79 to 2.02 and
1.60 to 1.17 ms. With the same number of reads through a Ref these
were 1.13 to 0.91 and 1.16 to 0.88 on V8, 5.15 to 3.38 and 2.86 to
2.49 on Wasmtime. As above, 11 and nine warm samples respectively.
An intermediate version still fetched the function token through
the site and took 0.72 and 3.59 ms for the first loop. Main fell
from 7,644,029 constructions to 7,590,506. The release bytecode
fixture shrank by 71 bytes. Ray and requests were unchanged.

Reproduced bootstrap. Passed 1,312 compiler and conformance tests and
77 SDK and host tests. Matched 538 diagnostic cases, 84 public surfaces,
311 inspections, 480 edit cases and 24 section boundaries. Checked
30 combinations of runtime and producer versions, instrumentation and
optimization on dependent initializers. Across a further 216 changes
to two constants with up to 310 preceding functions, all warm and
fresh bytes and executions agreed. Those initializer changes took the
full invalidation path.

## Avoid rebuilding common call inputs

Reuse ordinary source labels and allocate argument and hint arrays at
their final lengths. Keep the saved callee with the indirect invocation
that needs it. Reject incompatible groups before truncating the vectors,
and return an explicit unchanged result. Keep mutable storage for a
receiver retry, preference adjustment, narrowed read or row restriction
inside that branch. Avoid constructing instructions solely to overwrite
them later.

Argument binding now returns an optional complete position vector.
A missing default still has position -1. Share the immutable identity
orders for zero through eight parameters and retain the general search
for reordered or wider signatures. Testing six and twenty as the bound
saved no further allocations. A separate identity representation in
each candidate saved only about 10,000 objects compared with almost
96,000 for the shared vectors.

On the merged compiler input this takes 7,590,506 constructions to
7,198,385 and the estimated allocation volume from 290.2 to 278.0 MB.
This includes 138,520 fewer temporary locations and 30,280 fewer IR
nodes. Five alternating process pairs measured the following medians.

| Input | Peak KiB before / after | Full ms | Edit ms |
| --- | ---: | ---: | ---: |
| Frozen | 511,824 / 503,840 | 193.56 / 191.95 | 2.75 / 2.76 |
| Merged | 607,904 / 596,912 | 309.67 / 307.59 | 3.66 / 3.75 |

Peak is still sensitive to collection placement. Two merged controls
and one candidate exceeded 840,000 KiB. An intermediate version without
the location changes had a merged median of 756,736 KiB. A separate
collection trace of the combined prototype measured 586–594 MiB for
both versions. Treat the small timing changes as inconclusive.

Rebuilt to a fixed point. The 1,312 compiler and conformance checks,
77 SDK and host tests, diagnostic and binary comparisons and inspection
round trips passed. A separate argument matrix exercised 18 arities up
to 115, including the cache boundary, complete and reversed orders,
omitted defaults and empty calls. All 108 valid combinations produced
identical binaries and ran on V8 at all three levels with and without
instrumentation. The 54 invalid inputs preserved diagnostics.

## Recheck local values inside closed direct calls

A call previously disqualified the entire body from local edits.
Use the existing non-editor replay proof for expressions over plain
parameters and fixed, primitive function signatures. Verify the source
edits against the original queue, including every callee slot, type,
effect, argument position and span. Keep both representations correct.
The next dependency check needs the unpruned body. The emitter needs
the renumbered calls and folded literals in the live body.

Reapply the local promotion pass in isolation. Check tail recursion
against the live function index. Allow references to retained runtime
helpers and existing program functions only when every operand width
and target agree and the old body reproduces the linked bytes exactly.
Changes to sites, locals or token tables still require a complete link.

Added four functions to the merged input, including an unused helper,
a literal that is folded and a wrapper around the compiler's digit
conversion. Alternating a single addition inside a direct call took
222.57 to 3.33 ms (nine warm measurements). The compiler checked one
body and emitted one instead of checking 1,639 and emitting 1,488.
Changing 0 to 1 introduces a panic site and must relink. Checking just
one body still took that case from 232.20 to 107.72 ms. The merged
full-build construction count was unchanged.

The existing SDK cache test covers pruning, folded calls, pending checks,
tail recursion and a change in reachability. Across 1,600 additional
fresh versus cached builds and 240 checks, tested both optimization
settings and instrumentation modes, overloads, changed loads, labels,
recursion, failures and recovery, simultaneous edits and wide call
indices. Also compared 768 resizes and 24 section boundary cases.
Bootstrap, compiler, conformance, SDK, host and inspection checks passed.

## Refresh direct users of a folded literal together

Share the reachability predicate for a nullary literal. Accumulate
changed literal values while checking a revision. After all bodies
are checked, find the live users in the existing dependency graph
and project each affected body once. The substituted value takes the
caller's span. Reachability folds the original queue in one pass, so
a transitive caller still has the same target. Require a full rebuild
if a live caller lacks a replay proof. This retains no extra bodies.

In a merged project with two direct users and a transitive caller,
changing the shared literal checked one body and emitted two. Previously
it checked 1,642 and emitted 1,490. Eleven warm alternations measured
238.68 to 3.49 ms with matching output and execution. The SDK test
edits a literal and one of its users together. Added diagnostic runs
compared another 1,120 fresh and retained builds, 400 pending checks
and 400 V8 calls. Cases included multiple embedded copies, exports,
pruned and cross-module uses, generic targets, function values, overloads
and callers with mutable state. The ordinary bootstrap, compiler,
conformance, SDK, host and binary comparisons also passed.

## Move source positions in closed primitive bodies

A growing literal used to force checking and linking almost all of the
compiler. Keep the header and replay checks. Allow source positions to
move only for closed primitive bodies. Verify both the old and new
positions of each changed token against its checked instruction.
Preserve the live call targets while taking the new spans. Editor
observation frames continue to use their own movement rules.

For cached links the artifact writer now records packed offsets into
the public JSON for sites, function signatures and each exported alias.
Only the offsets and alias owners survive. Reuse the existing site
numbers and private runtime tables when every non-position field
matches. Compare each old serialized span before rewriting it. Adjust
the remaining offsets for changes in decimal widths and replace the
section length, source marks and final source map. If only line starts
change, rebuild the map without emitting any bodies. An added or
removed site, changed call target or failed byte comparison still
forces a fresh link.

On the merged input plus a small chain of functions the edit changed
from 99 to 100 and back. Checking the affected function alone reduced
the median from 231.74 to 107.68 ms in a trial with a full link.
With the new relinker, thirteen warm alternations measured 228.78
to 11.90 ms, reusing 1,487 of 1,488 bodies and matching fresh bytes.
Four pairs on the unmodified benchmarks measured 191.52 to 191.46 ms
full, 2.81 to 2.89 edit and 511,192 to 514,544 KiB frozen. On main
the same medians were 307.33 to 306.77 ms, 3.65 to 3.52 ms and
612,592 to 603,048 KiB. Each version still had an outlying peak.

The SDK regression covers line changes at fixed offsets, moved calls
and panic sites, multiple export names, pending checks and a site-count
fallback. Disposable comparisons matched 2,160 builds, 720 queued
checks and 120 inspections across source widths, line endings, UTF-16
text, multiple files and both instrumentation settings. Also repeated
the direct call and folded literal matrices (720 and 760 builds), code
section boundary cases, bootstrap, compiler, SDK, host, conformance,
inspection and binary checks.

## Reuse hashes for exact byte ranges

Memoize the initial-seed hash on each text span. Keep the arbitrary
seed path for streaming custom hashers. A zero hash recomputes. Views
start uncached and an in-place append clears the entry. A first trial
with a separate byte for append eligibility grew each header. Reuse
the existing shared bit field to distinguish a shared prefix with
space for one successor from a slice or spent prefix. Sharing the
latter again must preserve this distinction. Deliberately resetting
the flag failed the expanded storage fixture at both optimization
levels.

Across four pairs, frozen full builds measured 191.91 to 186.97 ms
and edits 2.80 to 2.86 ms. On merged main these were 307.08 to
294.73 ms and 3.67 to 3.68 ms. Peaks were variable, including
591,120 to 778,352 KiB before and 603,536 to 785,584 KiB after
on main. Allocation counts were unchanged within four objects.
The 262,144-lookup string loop fell from 5.52 to 2.64 ms on V8
and 14.75 to 8.80 ms on Wasmtime before post-link. Release times
fell from 6.67 to 3.00 and 12.16 to 7.12 ms. A native compiler
run measured 1,610 to 1,601 ms. Bootstrap, storage, compiler,
conformance, host, SDK, inspection, effect and public API checks
passed. Recompiling the runtime changes the emitted runtime bytes.

## Send snapshot inputs directly to their destination

Each candidate copy has one consumer. Record that consumer for the
rewrite and send the input directly to it in the retention graph.
Unknown ownership still goes to vertex zero and an observation has
no retention edge. Build the reverse adjacency list as loads arrive.
The general call graph shares the list builder and still handles
indirect cycles. Keep the scan for writes before the walk. Combining
them and deferring the ownership decisions in a queue needed more
temporary storage.

On main, constructions dropped from 7,198,389 to 7,145,041. The
estimated field and element payload dropped by 1.27 MB. Three
alternating runs gave 188.22 to 187.19 ms frozen and 295.00 to
295.46 ms merged. Native compilation moved from 1,602.79 to
1,583.48 ms on main and 1,025.97 to 1,024.96 ms frozen. Short main
peak medians were 602,176 and 764,544 KiB. The original also reached
827,008 KiB. Separate traces showed 583–591 vs 597–601 MiB and a
similar 81–89 MiB live after later major collections. Bootstrap, the
compiler, conformance, hosts, SDK, inspections and 54 effect cases
passed. All 84 comparison binaries were identical.

Also tested keeping ranges of direct edges across cleanup lowering
in the suspension pass. This reduced the second walk from 1,486 to
110 functions. It saved a further 17,038 constructions and about
2 ms in V8. It needed extra state for preserving callback order and
retiring arms. The native main build took 1,596.52 ms and the
traces peaked at 609–613 MiB. Leave that pass unchanged.

## Keep unaliased record updates in Wasm locals

For simple field assignments to a proven local, evaluate the input,
then read the current base. An input can itself replace the base.
Keep the existing copy when an old value escapes. Reuse a unique
value for a concrete record containing references, and use the
ordinary write path through a temporary cell for a dynamic witness.
Keep a write dispatch entry even if all the writers were promoted.
The added storage case trapped without that entry. Other runtimes,
borrowed places and unproven layouts still use the ordinary place.
The two older runtime samples produced identical bytes for all
three comparison projects with the updated compiler.

Main constructions dropped from 7,145,041 to 7,010,011, including
115,840 fewer cells. Estimated payload fell by 3.27 MB. Four paired
runs on the frozen input measured 186.50 to 187.93 ms and edits 2.91
to 2.86 ms. Main took 295.54 to 294.00 ms and 3.58 to 3.78 ms. Native
main stayed near 1,582 ms. The local record loop of 262,144 updates
improved from 2.84 to 1.74 ms on V8 and 11.99 to 10.23 on Wasmtime.
After post-link those were 3.52 to 2.25 and 10.13 to 8.79 ms.
Bootstrap, storage, compiler, conformance, SDK, host, inspections and
effects passed. Five comparison modules changed code and all 84
retained their public contracts. Additional runs covered suspension,
deferred cleanup, replacement, borrowing and saved mutable fields.

An alternative specialized integer cell saved 3.40 MB of payload
and brought native main down to 1,443 ms. But a borrowed integer
loop on Wasmtime slowed from 0.85 to 2.01 ms and 0.50 to 1.71 ms
after post-link. Frozen native builds regressed from 1,027 to
1,051 ms and merged V8 from 294 to 298. Reusing a place field as
integer storage gave no consistent win either. Also dropped inline
token positions. Removing 285,632 spans required rebuilding 262,458
of them and increased payload by 3.52 MB. Three different layouts
for indexing local names saved only 9,000–57,000 constructions and
took 295–297 ms vs 294 on merged input.

For comparison, a separate forced collection of a single main build
just before the local update change retained 65,679,960 bytes vs
107,281,888 on main. Dropping the linked image left 60,494,048.
Dropping only the checked data left 49,032,928. Dropping both left
43,624,920. Dropping the workspace as well left 14,906,488. These
are overlapping retained sets, measured apart from process peaks.

## Transfer only the function bodies that changed

Repeated edits of one function still moved all 2,573,687 bytes back
from Wasm. A profile of 547 edits spent 20% of its samples reading
bytes. An optional compiler entry returns overwrites only after the
existing local link proofs have verified the previous bytes, function
lengths, marks, sites and source positions. A no-op has zero writes.
The compiler remembers the latest replacement for each changed
function. A full result merges all of them with the new edits in
function order. Only the new edits can shift offsets.

One private pre-Binaryen byte array per SDK session lets the host apply
the writes without trusting bytes exposed to callers. This costs one
module of retained JS buffer space. Keep that copy separate from
the release cache. An inspection, check, failed or overlapping lease
leaves the next call requiring a complete transfer. Compatibility with
older compilers and callers uses the original session entry.

With only the transfer change, two 600-edit runs gave 2.34 and 2.35 ms
vs 2.79 and 2.84. Also keeping the guest's overwrites apart until a
full link gave 2.20 and 2.19 ms. The final implementation with explicit
return values rather than an output parameter took 2.15 and 2.18 ms
over 650 edits vs 2.80 and 2.78. Peaks were 378 and 402 MiB vs 442 and
519. Four alternating build and edit runs gave 187.67 to 187.02 ms
and 2.84 to 2.43 ms frozen, 298.31 to 295.52 and 3.78 to 3.01 on
main. Main peaks varied widely from 606,480 to 853,440 KiB after.

Bootstrap, 1,316 compiler and conformance tests, 78 SDK, JS host and
integration tests, 538 diagnostic comparisons, 84 binaries and the
inspection corpus passed. In a separate stress run, 540 successful
builds matched fresh results including analysis, artifacts and optional
WAT. Alternated mutation and transfer of returned buffers, concurrent
requests, checks, failures, instrumentation and all three optimization
levels. A further 1,152 comparisons varied code and source lengths.
The direct session test applies individual writes, flushes them into
a complete result and runs both exports after a width change.

## Reuse short uploads and decoded compiler sources

The previous threshold skipped most file paths and the complete
one-function modules in the 500-file SDK workspace. Include short
uploads in the same weak batch. Reuse a decoded library source
while the compiler holds that exact Wasm string. Retain the threshold
for guest output alone. Caching every identifier helped inspections
but increased the heap after three main inspections and diagnostic
collections from 58.94 to 62.27 MB. The selected changes left 59.08 MB
and added 82 kB to one retained compile. Outside a compiler lease the
ordinary host makes no new entries. Byte results always get fresh
arrays.

Across two runs with 101 edits per method, median compilation on the
500-file workspace went from 1.86–1.92 to 1.03–1.06 ms. Checking went
from 1.58–1.62 to 0.74–0.75 ms. The shorter inspection sample went
from 8.41–8.54 to 7.58–7.63 ms. Two 530-edit runs on the main input
went from 2.18–2.19 to 2.07 ms. The integrated version took 2.06 ms
over 730 edits and 0.98 ms on 201 workspace edits. The SDK and host
suites, including lossless encoding, byte snapshots and per-instance
reuse, passed along with 244 further fresh comparisons.

## Reuse compiled instructions on an exact hit

A zero-write response preserves the previous linked bytes. Give
each changed image a fresh module slot, even when reusing its private
byte array. The post-link slot belongs to the existing byte-checked
release cache. Use weak module references, clone the compiled module
and associate its frozen metadata with the clone. An unsupported
clone or collected module goes through WebAssembly compilation again.
Caller properties and byte mutations must stay local to one result.

On two unchanged 460-repeat main runs, recompiling took 1.80 ms.
Returning the same JS object took 0.40–0.41 ms but allowed clients
to share properties. Cloning and rechecking the metadata took
0.55 ms. The integrated version cloning with the validated artifact
took 0.40 ms at the median and 1.03 ms at p95 over 730 repetitions.
Alternating edits still took 2.06 ms. All 78 focused tests and
284 additional fresh comparisons passed, including switching
optimization modes and modifying returned bytes.

## Read an expression token once

Cursor tests for a single spelling accounted for 2.55 million comparisons
in the full main build. Load the head once after entering the expression.
Use the lexer's spelling predicate so quoted identifiers and literal
pieces keep their meaning. Use the same guard before postfix checks,
and keep the existing new-line and continuation rules. Grouping
precedence by operator length as well lost the gain on the frozen input
(188.94 vs 178.46 ms). Keep the original precedence table.

Qualified union member lookup already has a resolved family. Read
the member descriptor's unqualified declaration name. This avoided
21,661 allocations on main. Rebuilding a qualified key saved fewer,
and threading the base name through four functions had little benefit.

The combined change took 179.62 vs 186.86 ms on the frozen workload
(509,072 vs 516,128 KiB) and 283.86 vs 298.44 ms on main (624,208 vs
609,504 KiB), medians of three rotated runs. Edit times were 2.27
vs 2.31 and 2.90 vs 2.82 ms. The parser change alone took 1,549
vs 1,582 ms on native main. Checked 12,174 parse results, 378
variant probes, 268 fresh comparisons during edits, conformance,
and the host and compiler suites.

Also tried skipping temporary single-element arrays for simple
types and names, sharing source spans and caching layout widths.
Four combinations saved 128,000–203,000 constructions and at most
4.5 ms on main. Frozen peak rose from 512,368 to 677,312–690,512
KiB in all four, reproducing an earlier rise on the same input.
Discarded those changes.

## Bound the specialization index

The first type argument was the only bucket selector. Many applications
of the same declaration with a common first parameter gave a quadratic
scan, as did unrelated declarations sharing that parameter. Keeping
a dictionary for every lookup raised the 4,096-lookup identity kernel
from 201 to 853 µs on V8 and 581 to 4,646 µs on Wasmtime. Integer hash
buckets required collision checks and left a separate unbounded list
for unresolved arguments.

Keep up to eight entries per first handle, storing only the ordered
suffix. Use a dictionary of declaration and ordered canonical names
for overflow and signatures waiting on recursive type handles. Always
probe that dictionary on a miss. Bounds of four and sixteen gave
similar results. The integrated kernel took 188 and 573 µs with one
additional record and two additional dynamic arrays for setup.

For 3,600 checked functions, calling a two-parameter generic with a
common first argument went from 150.57 to 100.70 ms. Varying only
the middle of three arguments went from 151.54 to 103.31 ms. Building
a generic object went from 147.95 to 94.21 ms. The distinct first
argument control took 99.82 vs 95.55 ms. All four binaries matched.
The compiler, SDK, conformance and host tests passed. Extended the
existing interning fixture with two declarations sharing 32 signatures,
argument order, arity and late registration in two positions.

Full main builds took 281.61 vs 281.03 ms on V8, 1,400.33 vs 1,550.51
ms on Wasmtime. The native change repeated in three independent
comparisons. The frozen V8 median was 179.33 vs 177.52 ms, edit 2.26
vs 2.24 ms and peak 514,992 vs 503,216 KiB. Main peaks spanned
614,240–828,416 KiB across the two variants.

## Reuse checks across generic declarations and module constants

A pure program returns no effect summaries. Each template probe was
therefore walking the entire checked function queue again. Keep the
lengths of the proven pure target and type prefixes for the presence
test. Inference still sees the whole program if a probe introduces
the first effect. An existing summary prefix retains the original
invalidation rules.

Enqueue constants as pending initializer checks. Traverse the graph
reachable from those roots once and use strongly connected components
to rule out acyclic roots. A self edge counts as a cycle. Preserve
the ordered callback and witness checks for indirect calls. Discharge
the roots only if later handler, dispatch or type metadata cannot
change the graph. The initial snapshot retains its own pending list.

Checking 1,700 generic declarations took 190.31 ms originally,
96.64 after skipping previously checked functions and 60.82 after
indexing initializers. Skipping previously checked types as well
took the distinct-type case from 93.87 to 78.89 ms. Paged queues for
both type descriptors and specialization entries took 70.98 ms but
raised a frozen peak from 503,392 to 612,800 KiB and the native main
build from 1,403 to 1,450 ms. Kept the original arrays.

With 1,800 constants in a chain, the integrated checker took 15.29
vs 404.29 ms. With 1,800 independent constants and as many templates,
sharing the cycle proof cut 168.98 to 37.74 ms. With a common helper
it cut 309.40 to 42.99 ms. All emitted bytes matched. The initial
combined prototype took 178.64 vs 177.77 ms frozen, 283.91 vs 281.73
on main and 1,393.98 vs 1,403.24 on native main.

Checked 195 cycle cases, 240 combinations of generic and concrete
effects, 54 handler examples and the regular compiler, conformance
and SDK suites. Extended the existing session comparison to introduce
a cycle, replace it with the first effect in a generic declaration
and repair the program.

## Append exported names in place

Publishing a name used to read a snapshot, append and store it back.
Lend the existing list for the append. Use a singleton on the first
export in each scope. Keep the existing duplicate and visibility rules.

Checking 9,200 distinct public functions took 75.50 vs 203.81 ms.
With overload resolution in each body the times were 98.90 vs 228.20
ms. Removing the list first still took 193.15 and 223.79 ms. Updating
with a default factory took 76.33 and 98.11 ms but made 3,203 more
allocations in the main build than updating on a hit. Extending the
change to several unrelated small lists showed no further gain in
the large-export case. Checked 120 import graphs including cycles,
aliasing, duplicate exports, file reordering and wildcard conflicts.

On main the comparison went from 284.20 to 285.13 ms on V8 and
1,394.17 to 1,393.20 ms on Wasmtime. Frozen full builds took 178.47
vs 179.48 ms, edits 2.52 vs 2.21 ms and peak 526,352 vs 506,160 KiB.
The main workload paid 9,312 extra constructions for callbacks.
The benefit is on larger modules.

## Reuse effect proofs across template checks

Track the last cleanup target at enqueue time. A suffix that adds one
invalidates prior summaries. A probe that needs diagnostics only can read
the converged summaries directly, avoiding a copy of the entire array.
On 1,800 declarations with a row, checking took 58.96 ms originally,
42.34 ms with cleanup tracking, 51.09 ms with direct reads and 33.50 ms
with both changes.

If a single probe adds the first declared row to an otherwise pure program,
prove once per batch of probes that there are no effect sources in the old
graph. Both successful and failed proofs are local to that program. Keep
the full path with handlers, dispatch, cleanup, callbacks or editor tracing.
A pure declaration alone is insufficient evidence for this shortcut.

On 4,000 generic declarations introducing an effect, checking went from
800.11 to 701.08 ms with the first two changes and to 96.61 ms with
the additional proof. Existing rows went from 207.11 to 64.32 ms.
Tested 495 extra differential cases including repeated invalid edits,
with 132 valid results. Ran handler, bootstrap, conformance, byte and
diagnostic comparisons as well. Including the preceding exports change,
main took 282.26 vs 283.06 ms on V8, 1,392.04 vs 1,394.42 ms on
Wasmtime. Frozen peak was 504,240 vs 514,416 KiB in three rotated runs.

## Index large method and implementation groups

Reuse bound method headers during contract and overlap checks. For
groups of at least 24 declarations, select the matching concrete
nominal owners and merge them with all general candidates in declaration
order. Keep requirements, aliases, blanket and structural patterns in
the general list. A static call may use the declaration of a closed
receiver. Unification looks at the actual pattern. Retain the full
overload set for mismatch diagnostics and its original width for
argument grouping. Check both sides of a coherent pair conservatively.

Testing cutoffs of 8, 12, 24 and 64 found an increase of about
25–35 ms on native main with the lower two cutoffs. Keep the shorter
standard library lists on the ordinary path. Checking 850 different
receiver types gave these V8 medians in ms. Each row adds one call
per type, with the same method name across the program.

| Case | Before | After |
| --- | ---: | ---: |
| Inherent method | 67.61 | 24.77 |
| Two overloads | 114.12 | 33.75 |
| Trait implementation | 285.16 | 29.02 |
| Generic trait bound | 340.40 | 34.38 |
| Default method | 389.01 | 32.66 |
| Dynamic dispatch | 408.19 | 32.53 |
| Static function reference | 60.36 | 28.15 |

Checking 330 explicit pairs of equality and hash implementations
took 23.87 vs 213.20 ms. Compared check, editor and compile results
with and without reuse in 670 additional cases including crossed
bounds, aliases, ambiguity, argument labels and reordered declarations.
Matched all 538 diagnostic comparisons, 84 binaries and 311 inspection
checks. The regression crosses the cutoff, executes a default and
a dynamic call, introduces an overlap through an alias, then repairs it.

Three rotated process pairs on the merged compiler moved from 285.22
to 283.55 ms, 2.94 to 2.92 ms per edit and 626,160 to 616,096 KiB.
Peak varied up to 853,152 KiB. Frozen full, edit and peak went from
178.03 to 178.10 ms, 2.25 to 2.25 ms and 514,272 to 507,344 KiB.
The native main build took 1,395.77 vs 1,390.43 ms.

## Compare short string literals in one word

A profile of the main workload showed 2.39 million calls to the
literal comparison loop after the initial length check. For one to
four UTF-8 bytes pass the little-endian operand directly. A helper
per width checks the length, loads only bytes in the actual span and
compares the bits. Keep the old paths for empty and longer strings
and for runtime objects without these helpers. No host ABI changes.

For 262,144 comparisons with alternating hits and misses, equal-length
inputs, median ms before and after on each host were as follows.
The chain tests nine literals, with the possible hit last.

| Test | V8 | V8 release | Wasmtime | Wasmtime release |
| --- | ---: | ---: | ---: | ---: |
| One byte | 0.321 / 0.235 | 0.351 / 0.222 | 1.496 / 1.167 | 0.971 / 0.569 |
| Three bytes | 0.398 / 0.375 | 0.384 / 0.385 | 1.627 / 1.284 | 1.114 / 0.825 |
| Four bytes | 0.498 / 0.431 | 0.512 / 0.435 | 1.855 / 1.341 | 1.328 / 0.882 |
| Chain | 1.878 / 1.642 | 2.907 / 2.355 | 7.026 / 4.559 | 6.348 / 3.979 |

The combined kernel grew by 312 bytes before post-link and shrank by
308 after. An isolated single comparison saved 92–132 bytes. The
prototype changed the full V8 build from 282.27 to 282.40 ms on
main, 178.76 to 177.46 ms frozen, and 1,393.90 to 1,387.05 ms on
native main. Four-rotation main peaks ranged from 618,784 to 846,704
KiB across both stages. No consistent peak improvement.

Tested all four old/new compiler and runtime pairs over 4,584 cases
including embedded zeros, slices, UTF-8 and edits. Extended the
relocation fixture to include all four widths. The bootstrap, 1,394
tests, 311 inspection cases and 54 handler cases passed. On the
comparison corpus four of 84 binaries changed. Public interfaces
and all 538 diagnostic results matched.

## Leave bounded room after large byte appends

Revisited oversized appends with explicit limits. A bulk append larger
than the current doubling policy would allocate the exact byte length.
In the main compiler link, writing the next section ID then copied
the entire 2.31 MB prefix into a 4.62 MB array. For a builder only,
reserve the smallest of the old length, one eighth of the required
length and 512 KiB. Leave requests from 256 MiB up at the exact size.
An empty prefix still gets zero reserve. If the caller stops writing
this can retain up to 512 KiB of spare space. A quarter-size limit
held about 230 KB more in the main build. A 128 KiB absolute limit
still needed the extra copy.

A 256 KiB prefix followed by 1 MiB, a snapshot and 80 KiB more
measured 1.47 to 0.91 ms on V8 and 0.135 to 0.095 ms on Wasmtime.
Estimated construction volume dropped 4.3 MB. After 11 calls in a
separate forced-collection diagnostic, live heap was 66.19 vs 64.18 MB.
In four rotated processes the frozen peak median was 562,456 vs
492,344 KiB, main 722,040 vs 797,752 KiB. Main peaks still spanned
both collection schedules. The frozen full build took 177.59 vs
177.84 ms, main 280.20 vs 281.45 ms and native main 1,389.01 vs
1,385.52 ms. Keep this for the measured copy and retention savings.

Added a second writer to the standard library snapshot test. Checked
44 widths from empty to 4 MiB at three optimization levels on both
hosts, including equality, hashing and sliced self-append. The library
suite, bootstrap, 1,394 focused tests and 311 inspection comparisons
passed. The helper changed 62 of 84 binaries without changing public
interfaces or diagnostics.

## Keep temporary generic types out of the concrete table

Copying the world for a template still left a large first-write cost.
Keep its new type names and descriptors in a per-probe suffix. The
existing concrete handles, names and specialization index stay in place.
A recursive type sees the same logical handle before and after completing
its fields. The normal path for arguments without concrete handles still
matches by canonical name. Lookup, effect inference, key witnesses and
element inference all see the suffix. The checked view only gets the
original order.

A 512-type cutoff missed gains at 350 types. With 30 types the difference
was small in either direction. Use the suffix uniformly in template
checks. Compared 6,000 distinct types each with a generic function,
plus one monomorphic function to introduce each type. Median SDK
check time in ms, three measurements after three warmups.

| Template workload | Before | After |
| --- | ---: | ---: |
| Each identity applied to its own type | 409.16 | 178.45 |
| Unused identity with a call to a common two-parameter helper | 647.98 | 201.24 |
| Recursive | 712.23 | 234.67 |
| Several shared type arguments | 817.05 | 301.38 |
| Generic record | 691.03 | 228.34 |

The full compiler input on Wasmtime measured 1,389.94 vs 1,391.82 ms.
Three rotated V8 comparisons of the all-probe prototype gave 280.08
vs 281.75 ms on main, 2.87 vs 2.76 ms per edit. Peak varied between
600,912 and 824,384 KiB. Tested sibling and recursive probes directly,
1,205 additional differential cases, 54 handler cases, 311 inspections
and the regular bootstrap and 1,394 focused tests. All 84 comparison
binaries matched byte for byte.

## Share immutable input on unchanged release builds

At 67d993d7 all 32 standard regression checks passed. Frozen full and
edit measured 178.46 and 2.25 ms with peaks of 488,960 and 717,760 KiB.
The construction count was 4,564,855. Unchanged release builds on
the larger input still copied and compared a 2.57 MB buffer per hit.

Mark an image read-only before publishing it to post-link, including
while a dynamic import is pending. Detach it before any body write.
The caller always gets independent bytes. An identical immutable input
can now match by identity. Otherwise compare all bytes, including the
last incomplete word, using the same helper as the JS host. Adopt the
new input on an equal hit. Continue to rebuild for WAT requests.

In 151 consecutive release builds, discarding the first four, median
frozen time fell from 1.328 to 0.333 ms and p95 from 2.418 to 1.026.
On main the median fell from 2.058 to 0.482 ms, p95 from 3.104 to
1.220 ms. A separate 33-build diagnostic retained 19,445,540 vs
22,018,935 bytes in ArrayBuffers. An edit immediately after a release
may need an extra copy if the caller requests raw Wasm.

The focused SDK and host suites passed. Tested 829 mixed requests with
25 invalid results, 401 transferred outputs, 42 old modules used again
after the final edit, and another 392 edits across optimization and
instrumentation modes. Added the transition from release to raw to
patched raw to release in the existing cache comparison.

## Keep temporary function registrations private

A generic body can instantiate another function with either abstract
or entirely concrete arguments. Each trial used to copy the existing
overflow dictionary on the first path, or the arrays of concrete
specializations on the second. Keep the existing chains and read
through to the inherited dictionary after a private miss. Start each
trial from the same empty set of changes. The type index already
uses the private suffix described above.

Three measured checks after three warmups on 6,500 models, in ms.
Each model has a generic body and a call with a different concrete type.

| Concrete prefix and registration during the trial | Shared on write | Private overflow only | All additions private |
| --- | ---: | ---: | ---: |
| Distinct first arguments, new concrete application | 440.66 | 441.86 | 305.22 |
| Common first argument, new concrete application | 598.90 | 554.03 | 309.10 |
| Common first argument, new abstract application | 368.33 | 291.44 | 304.30 |

These runs used the prototype. The final code keeps the original empty
index when there is nothing to inherit. Moving the two work queues to
their final pages before checking templates made little difference.
Verified access to both kinds of inherited entries, trial isolation and
abstract and concrete additions in the existing interning fixture.
Compared 710 generated programs with and without caching against the
preceding build, plus conformance, host tests and bootstrap parity.

A separate scanner trial shared a layout object for tokens with the
same line, indentation and documentation. The smaller tokens cut the
allocation estimate by about 2.5 MB, but added a dependent load in the
parser. Frozen time moved from 178.76 to 180.36 ms, and the merged
workload's median process peak moved from 640,136 to 870,976 KiB
over four rounds. Kept the original representation.

## Check the most specific overload first

Keep the first highest score as the diagnostic fallback. Prove its
applicability before trying lower scores. If the probe fails, continue
in declaration order, skipping only the probe already performed. A tie
between applicable top choices is ambiguous. At a member cursor keep
the original traversal, because failed probes contribute to completion
on invalid code. Also reject an unmatched final label when the entire
preceding prefix already occupies its parameters.

For 720 free functions of one name and one call per type, five checks
after three warmups gave these V8 medians in ms.

| Argument | Before | After |
| --- | ---: | ---: |
| Concrete object | 292.36 | 191.23 |
| Object followed by generic argument | 444.36 | 250.04 |
| Common label | 283.92 | 183.25 |
| Distinct labels | 35.70 | 28.65 |

Three rotations measured 177.21 vs 176.99 ms on the frozen input
and 280.67 vs 280.92 on the merged input. Native main was 1,405.20
vs 1,411.62 ms. Frozen process peaks were 500,864 vs 499,904 KiB.
Main hit its higher peak in one of three control processes and two
of three updated processes, moving the median from 597,984 to
833,952 KiB. A later set with the same updated compiler gave
628,816, 843,024 and 825,344. Keep evaluating both workloads.

A different change shared the empty receiver set for free functions.
It removed another 64,663 constructions but the second major collection
in the measurement loop then left 108–109 MB live. The frozen median
reached 667,184 KiB. That change was dropped.

Both compilers passed the new portable generic fallback case. Compared
438 calls with reordered concrete, generic, numeric, grouped
and labeled arguments plus 312 method cases. Compared 720 editor
requests including 546 with errors and 460 with receiver details.
Bootstrap, host, inspections, diagnostics and 84 binaries matched.

## Reuse the concrete callback graph across template bodies

Effect checking used to find every type that might contain a callback,
including its recursive paths, for each template. Cache this graph on
first use within one batch. Start a work list with the new function
types and new parents of active concrete types. Keep the template set
separate so adding one callback does not copy the concrete table.

A probe replacing a concrete descriptor or defining a previously
missing child falls back to the full walk. Missing children include
factory results, which can close a recursive path even though every
factory is already active. No cache crosses a concrete check.

Three rotations of independent checks, median milliseconds

| Body or concrete type | Templates | Previous | Shared |
| --- | ---: | ---: | ---: |
| Identity | 2,500 | 225.20 | 85.37 |
| Array parameter | 2,500 | 229.78 | 97.10 |
| Invoke a generic callback | 2,500 | 251.44 | 112.16 |
| Keep a concrete callback | 2,500 | 238.69 | 95.47 |
| One unique callback per concrete type | 1,800 | 304.19 | 75.05 |
| Store each unique callback in a record | 1,800 | 1,175.05 | 92.06 |

Only skipping probes without new callbacks left the third case
quadratic. At 6,100 record cases separating the sets also improved
on copying the concrete set, 370.37 to 308.86 ms. Merged compiler
constructions fell from 7,002,867 to 6,791,891. Three process
medians were 178.99 ms and 488,800 KiB frozen, 280.01 ms and
653,056 KiB merged. Native merged was 1,429.61 ms.

Added a direct check of factory cycles, sibling isolation and
descriptor replacement to the existing type table test. Compared 672
additional generated programs (462 valid), 54 effect executions, the
editor and inspection corpus, diagnostics and all 84 binaries.
Bootstrap and the compiler, SDK and host suites passed.

## Walk single children directly and shrink instruction copies

A typed projection can mark its collection leaves in place. If just
one nested field remains, return the field directly and tail call the
walker. Keep the existing vector path for siblings and older runtimes.
A pending list starts with a bare vector. Only another batch on top
needs a link. After marking a record first, neither recursion through
a trait nor a direct child consumes another stack frame.

On the merged input this removed 97,045 work items and 41,979 vectors.
On its own the walker moved the frozen median from 488,800 to 669,808
KiB. V8 collected while more data was live. In the same experiment,
sharing default literal bits and effect bounds across instructions
gave 495,680 KiB frozen and 582,336 KiB merged. A repeat measured
484,992 and 578,112 KiB, 176.35 and 280.32 ms. Moving only these two
immutable fields out of line keeps the array leaf traversal unchanged.
Together the changes reduced the merged estimate from 264.1 to
259.8 MB and constructions from 6,791,891 to 6,666,467.
The public instruction view still presents the original fields.

Moving the row as well created a new mutable child on every
instruction and increased native merged compilation time by about
50 ms. Making the bits alone optional lost most of the savings
and left the frozen peak at 664,960 KiB. Kept neither alternative.

Wall time in ms for 262,144 snapshots, Voyd / release

| Storage | V8 before | V8 after | Wasmtime before | Wasmtime after |
| --- | ---: | ---: | ---: | ---: |
| Leaf | 1.81 / 1.96 | 1.75 / 1.88 | 15.72 / 12.82 | 15.59 / 12.66 |
| Single | 4.07 / 4.59 | 3.44 / 3.96 | 29.31 / 24.46 | 27.44 / 23.14 |
| Chain | 8.78 / 9.12 | 5.81 / 6.98 | 50.41 / 38.96 | 45.07 / 35.53 |
| Siblings | 8.60 / 9.27 | 7.40 / 7.70 | 54.92 / 45.97 | 50.80 / 42.17 |
| Optional | 12.10 / 12.32 | 10.83 / 11.31 | 80.91 / 69.86 | 75.08 / 66.95 |

Three native compiler rotations took 1,424.45 vs 1,426.67 ms on
the merged input and 1,015.06 vs 1,004.38 ms on frozen. Tested 40
different iteration counts with arrays, buffers, dictionaries,
nested siblings and optionals at all three levels on both hosts.
Added a portable four-leaf mutation case. The bootstrap, compiler,
conformance, host, SDK, inspection and editor tests passed. All
compared public surfaces and diagnostics matched. The changed
runtime affected 81 of 84 binaries. Linking four older runtimes
produced identical bytes on all three tested compiler inputs.

## Compare large byte views with the Node primitive when available

The shared byte checker runs on compiler inputs, ABI metadata and
post-link hits. Use Node's native comparator on the original views
when the runtime provides the built-in module. Keep the portable
word and tail loop for browser workers. Both paths check every byte.

A 1,209,624-byte equal input took 95.66 vs 20.52 microseconds.
A manual eight-word unroll took 78.65. Three pairs of 650 edits on
the merged input measured 2.055 vs 1.925 ms median and 6.114 vs
5.159 ms p95 (median of the three percentiles). Four earlier pairs
of 600 edits measured 2.078 vs 1.946 ms. Every edit matched its
expected digest and reused the frozen artifact.

Ran the comparator in a separate realm with and without Node, checking
aligned and unaligned views, zero and partial words and mismatches
near both ends. Replayed 332 compiler edits and 714 release and mixed
mode builds including buffer transfers and overlapping requests.
The SDK, host and self-host suites passed.

## Rule out irrelevant aggregate passes in one walk

Classify function signatures, locals and bodies once using the
existing tag, record and packed array candidates. Include direct
callee signatures, equality operands and folded literals. Packed
array accesses may introduce tags or scalar records. Keep a shared
zero binding for unchanged functions so scalar targets are valid
destinations even when their callers run both flow passes.

On the merged input, aggregate flow visits fell from 344,916 to
57,302 and tag rewrites from 171,921 to 100,876. The classification
adds lookups, but total string table probes fell from 1,665,383 to
1,433,737. Constructors fell from 6,666,467 to 6,651,516.

* Three rotated Wasmtime samples measured 1,427.71 vs 1,384.73 ms,
  consistent with a prior 1,436.55 vs 1,385.15. Folding classification
  into the suspension check instead measured 1,429.31 ms.
* V8 on the same input measured 280.94 vs 278.03 ms with peaks
  of 580,432 vs 701,824 KiB. Frozen measured 177.14 vs 176.08 ms
  and 487,552 vs 485,072 KiB. Too much variation for a memory claim.
* Five generated 1,600-function inputs on V8 measured 51.56 vs
  52.59 ms for scalars, 60.88 vs 59.34 for tags, 67.39 vs 66.31
  for records, 106.06 vs 100.78 for arrays and 112.13 vs 109.97
  for a mix. A scan still costs time in scalar-heavy programs.

Extended the aggregate fixture with a packed caller feeding a
scalar function. Checked 432 generated programs involving payload
and empty unions, records, multiple array widths, constants, callbacks
and cleanup. All 864 binary, surface and cost comparisons and 648
executions passed. The bootstrap, compiler, conformance, host, SDK,
inspection and editor checks passed with identical compared outputs.

## Rejected caching projected locations

Keeping the last field projection on the parent saved 238,884
constructions but created a cycle. After 14 batches of 32,768
operations, Wasmtime's deferred reference counter retained 128 MiB
of guest GC heap vs 64 KiB. A separate loop-local cache preserved
the 64 KiB result and saved 43,062 constructions. On 262,144 repeated
operations V8 took 2.51 vs 2.39 ms with a stable parent but 2.98 vs
3.30 when the parent changed. Wasmtime measured 12.41 vs 11.77 and
13.95 vs 14.17. Merged compiler times were 280.47 vs 283.36 ms on V8
and 1,432 vs 1,429 on Wasmtime. Neither strategy ships.

## Avoid constructing setup for ordinary calls

Keep the final call separate from argument setup. Direct calls can
return the instruction without appending it to a list and immediately
taking it back out. Staged arguments, chained receivers and defaults
keep their existing order. Track requests before either return.
Protect arguments from right to left as before, using a value result.
The first argument cannot invalidate an earlier argument. Visibility
and bound checks take a projected mutable location only on failure.
Use small initial buffers for candidate matches and type arguments.

This removed 31,297 field projections at the call checks. In total
the merged project fell from 6,651,516 to 6,586,278 constructions
and the estimated payload fell from 259.19 to 255.72 MB. Keeping a
copy of the type environment instead added 19 large table copies.

In three rotations of five builds per workload, the
prototype before the empty-choices guard measured 176.04 vs 174.79 ms
on frozen and 274.34 vs 271.43 ms on merged. Pre-link peaks were
484,096 vs 498,192 KiB and 585,280 vs 581,440 KiB. Wasmtime measured
1,383.91 vs 1,375.24 ms, then 1,384.26 vs 1,376.91. Generating a
separate tagged result for a single decision saved another 36,694
constructions, but cost more on some overloaded inputs and complicated
merging grouped arguments with imported operations. Left that out.

The stages and runtimes reproduced. Passed 1,320 compiler and
conformance tests and 78 SDK, host and self-host tests. Matched 538
diagnostics, 84 binaries, 311 inspections, 720 editor requests, 438
scoring and argument cases, 312 method cases and 864 aggregate builds.

## Settle ordinary type equations before allocating a search

Read initial equations in reverse, completing introduced equations
before taking the next one. Descend into the final positional argument
without pushing a new pair. Check each label, passing unlabeled types
through unchanged. Positional matches still check bounds and all
available evidence. Allocate the result collector and witness counts
only if an unordered group needs exploring. For each trial, keep the
remaining choices below any groups introduced by its substitution.

On merged sources 8,920 searches needed no accumulator. This first
step went from 6,586,278 to 6,482,647 constructions. Descending the
last argument reached 6,414,622, or 250.65 MB estimated payload.
Returning whole type labels without descending saved only 17,117 on
top of the first step. In five warm SDK checks of 1,700 functions per
shape, medians in ms were

| Input | Before | Ordinary cases | Plus label slices only | Descend |
| --- | ---: | ---: | ---: | ---: |
| Nested array indexing | 56.52 | 55.85 | 54.72 | 54.64 |
| Generic receiver | 42.02 | 41.74 | 39.94 | 39.87 |
| Two concrete witnesses | 55.67 | 51.74 | 51.62 | 51.89 |
| Nested trait bound | 61.93 | 57.71 | 55.87 | 54.97 |
| Unordered alternatives | 63.37 | 56.29 | 55.10 | 55.30 |

On Wasmtime the same four stages measured 1,375.98, 1,353.85,
1,354.96 and 1,350.75 ms on the compiler. In four rotated V8
runs the last stage measured 269.70 vs 272.52 ms on merged and
173.68 vs 174.26 on frozen. Peak moved from 599,384 to 637,608
and 487,072 to 503,456 KiB respectively. The final cleanup checks
group widths before allocating choices and skips unused count keys.

In the existing semantic fixture check solution order, substitutions
across sibling choices, the caller's unchanged bindings and the search
limit. Compared 762 generated projects, 144 of which compiled, across
unions, bounds, nested boxes, records, tuples and functions. Matched
another 438 argument cases and 312 method cases in both cache modes.
Bootstrap, compiler, conformance, host, SDK, inspection and editor
tests passed, with 538 diagnostic results and 84 binaries unchanged.

## Retain a byte span for slices and appends

A Bytes local can feed indexed reads and also supply the range for a
slice or bulk append. Keep the original owner in its local and put the
cached backing storage after the offset and length. The store evaluates
the owner once. Refresh all three fields on each iteration. All other
consumers still disqualify the optimization, including a return of the
original Bytes value. A suspended function keeps its usual frame.

Medians in ms over 262,144 operations, 11 V8 and nine Wasmtime warm
samples per stage. These functions combined a length or index read
with a bulk transfer or returned a slice.

| Operation | V8 | V8 new | Wasmtime | Wasmtime new | Wasmtime release | Wasmtime release new |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scan then append | 3.228 | 3.045 | 16.854 | 4.528 | 6.963 | 3.881 |
| Scan then copy prefix | 2.918 | 2.759 | 16.084 | 4.827 | 6.941 | 4.297 |
| Return prefix | 0.228 | 0.228 | 6.026 | 4.035 | 3.104 | 1.675 |
| Check length then append | 2.685 | 2.210 | 5.356 | 3.356 | 3.099 | 2.439 |

Removing the cast alone measured 14.76 and 14.08 ms on the two scans
on Wasmtime. In the mixed module the read-only control on V8 measured
1.081 vs 1.195 ms and 1.168 vs 1.162 after release. Compiled alone,
the control was byte-identical on both levels.

The change saved 42,327 constructions and an estimated 1.31 MB on
the merged project. Wasmtime measured 1,355.01 vs 1,351.89 ms. Three
rotations on V8 measured 269.29 vs 268.82 ms on main and 172.42 vs
173.15 on frozen with respective peaks of 654,800 vs 597,408 and
488,704 vs 494,928 KiB. The local mixed-use test has a bigger gain.

Extended the storage fixture with a loop carrying distinct ranges and
an escape check on the dynamic type. Ran 540 cases on each host with
repeated snapshots, overlapping appends, UTF-8 splits, escaped keys and
all three optimization levels. Bootstrap, compiler, conformance, SDK,
host, editor and inspection checks passed. Compared 538 diagnostics and
84 public surfaces. Three binaries changed in the optimized mode.

## Relink independent expressions when their shape changes

A checked function consisting solely of closed scalar expressions and
its parameters can replace a different such body with the same
signature. Require the independent proof on both sides and a complete
local check. Keep calls, literal folding transitions, nominal values,
effects and cursor queries on their existing paths. Relink only when
both the old encoded body and all its recorded source marks match the
cached image. Private scalar scratch locals can move with the body.
Changes in runtime requirements and panic site count still cause a
complete emission. Recompute line starts only for changed files.

Alternated the last exported calculation in the merged compiler plus
four functions. Median of 11 edits after three warmups, in ms. Both
compilers produced identical module hashes for both versions.

| Change | Before | After |
| --- | ---: | ---: |
| Swap arguments of checked addition | 197.72 | 5.24 |
| Rearrange multiplication and subtraction | 205.86 | 10.39 |
| Insert a nested conditional | 206.39 | 10.27 |
| Return a parameter or select one with a conditional | 205.41 | 9.43 |
| Introduce an overflow site | 224.97 | 102.50 |

The first four rechecked and emitted one function, reusing 1,486
emissions. The last rechecked one and emitted all 1,487. In an
intermediate comparison rebuilding the whole line index cost about
2 ms per remap. Keeping it increased live heap after 81 edits from
62.85 to 63.04 MB. A separate attempt to avoid an intermediate
metadata buffer required sorting affected positions and retaining
their encoded replacements. Total constructed payload was similar
or higher on branch changes. Kept the direct walk of the span index.

Extended the SDK cache regression. Bootstrap, compiler, conformance,
host, SDK and editor checks passed. The 538 diagnostic, 84 binary and
311 inspection comparisons matched. A generated mix of 2,976 cached
builds (128 failures), 204 checks and 180 inspections compared with
fresh results across all three optimization levels and both counter
settings. Also repeated 864 resizing, 2,160 position, 720 direct call
and 760 folded call comparisons, code length boundaries and repeated
overwrites. A profile of the moved arithmetic case spent about 42%
of time decoding metadata and 18% writing source maps.

## Rejected parser sizing and shared labels

Sharing the initial empty labels of short positional argument lists
and reserving larger expression buffers saved 54,519 constructions
and about 1.7 MB of estimated payload. The compiler matched 700
generated cases. The frozen median moved from 172.42 to 171.99 ms,
the merged input from 269.29 to 268.77 ms and Wasmtime from 1,355
to 1,352 ms. Peak resident memory increased by about 96 MiB on
both V8 inputs in one rotation. A repeat with the new linker raised
the merged peak from 598,856 to 748,584 KiB and time from 280.02
to 284.48 ms. Kept the smaller arrays. Passing an already resolved
base name to variant lookup and a separate direct path for generic
bodies each saved fewer than 6,000 constructions with little time
difference and more calling conventions.

## Reuse unchanged source map segments

A profile of 283 alternating arithmetic edits on the merged input
spent 18% in mapping offsets, original lines and URI escapes. Keep
one packed byte end per mapped position on cached links only. Copy
the prefix that precedes the first patch and the suffix that follows
the last from the old module. Clip both at affected UTF-16 line
starts. A shift of the code section base invalidates the prefix.
The first mark of a suffix always needs its new relative fields.
A missing source disables reuse of the encoded sequence. Encode
the two reserved base64 digits and separators directly.

Earlier versions discarded all segments on any newline change or
tracked the highest original position seen in each file. Both
repeated work after shortening an expression near a trailing
newline. Use the earliest changed line start in either version.
Median of 13 shifted edits was 10.76 vs 7.92 ms. In separate
profiles with hashing outside the loop, swapping operands went
from 5.25 to 2.94 ms and moving arithmetic from 9.69 to 7.55 ms.
After 21 edits and diagnostic collections the live heap was
64.13 vs 64.23 MB. Estimated allocation payload in a complete
uncached compile dropped by 0.28 MB. Three rotated Wasmtime
samples measured 1,341.16 vs 1,342.58 ms. Three intermediate
V8 comparisons measured 183.73 vs 182.59 ms on frozen and
268.93 vs 270.82 on main. Peak medians were 497,792 vs 499,392
and 762,224 vs 776,288 KiB. No reliable full build gain.

The cache regression now moves a caller's line independently
of a callee's width. Checked 1,892 further valid builds of 53
functions in one file, including 268 line-only changes, 221 edits
with several bodies emitted, 36 failures, 172 intervening checks,
100 inspections and 144 mutated result buffers. All agreed with
fresh builds. Another 3,060 mixed expression builds, 960 resizes,
the position, call, folded call and boundary suites, bootstrap and
the full set of targeted checks also passed.

## Reuse immutable portions of large module metadata

On a changed module in a compiler session, try the writer's field
order when the decoded section has at least 65,536 code units. Parse
individual JSON values and groups of sites, with a target size of
16,384 code units to avoid a parse per site. Use exact textual equality
against previously validated, frozen values. A possible delimiter
inside a nested value cannot produce a complete independent JSON
fragment. Fall back to the original decoder on layout or parse
mismatch, then validate the whole header as usual. This is optional
for every caller. The first module, smaller sections and the one-shot
reader use the existing path. Old layouts remain supported. Only
a weak reference points to the previous fragments. Reuse decoded
values, always taking source slices from the current text.

A standalone timing of parsing and freezing the merged metadata was
3.36 ms. Splitting only by field gave 2.97 ms, grouping sites as
well gave 1.45, and decoding the earlier section again to compare
gave 1.93. The grouped decoder without a hit cost 3.91 ms, hence
the one-shot path. Median of the final 313 of 317 alternating SDK
calls, with the same segmented source map compiler on both sides.

| Edit | Before (ms) | After (ms) | Before p95 | After p95 |
| --- | ---: | ---: | ---: | ---: |
| Arithmetic | 7.52 | 5.38 | 14.08 | 7.51 |
| Nested branch | 7.53 | 5.29 | 13.94 | 7.36 |
| Conditional | 7.47 | 5.24 | 13.92 | 7.30 |
| Identical metadata | 2.98 | 2.96 | 4.01 | 3.67 |

The short branch run rose from 461 to 505 MiB peak. The other
three pairs differed by at most 8 MiB. In a separate series of 545
distinct arithmetic edits, retaining the first and last artifacts,
the median moved from 7.26 to 5.12 ms and peak from 658 to 655 MiB.
Across five diagnostic collections at intervals of 109 edits, the
old live heap stayed between 82.16 and 82.23 MB, the new between
80.04 and 80.11 MB. Periodic fresh comparisons included the complete
artifact and binary. The old and new readers agreed on 1,519 valid
and 285 rejected sections including Unicode, nesting, reordered,
older and incomplete metadata. Added a host regression for nested
delimiters and frozen values. Type checks and all 79 selected host,
SDK and integration tests passed.

## Measure syntax columns and qualified owners

A diagnostic build retaining just the declaration graph added 25.08 MB
to the 14.49 MB heap after collection on the merged input. The four
packed body columns for kinds, arities, names and spans accounted for
14.11 MB. Extra fields added another 5.25 MB. Separating argument
labels and spans into flat vectors per archived body saved about
2.4 MB in an editing session but moved the native median from
1,374 to 1,578 ms. A loop version still took 1,510 ms against 1,368.
Sharing labels with pre-sized argument lists and retaining flat spans
got back to within 5 ms on the native test. Process peaks on V8 grew
from 488,960 to 567,248 KiB on the historical workload and from
649,776 to 728,944 on the merged project. Kept the existing archive.
Comparing owner prefixes and sharing qualifier splits saved 12,448
constructions but also failed to improve native time (1,345 vs
1,349 ms). Dropped that change as well.

## Resolve imported variant families by module and type

Matching an unqualified variant without its family's original name
in scope scanned imports, then every type alias for each import.
With 160 exported generic unions, one i32 specialization and one
renamed import per union, matching two variants in each function
called the name splitting helpers over four million times. Index
imports by the consumer's module and resolved aliases by the exact
type they denote. Populate both only on the first fallback and record
specializations as they finish, including during body checks. Private
probes retain their own changes. Revisions already invalidate the
snapshot for changes in imports or visible headers.

With three warmups and four rotated SDK check samples per compiler,
the two-module case at 160 renamed specializations went from 255.21
to 14.24 ms and at 400 from 3,759.17 to 23.82 ms. With 400 plain
renamed unions it went from 41.89 to 19.15 ms. The 160-case probe
fell from 4,240,554 calls of the contextual lookup, base and parent
helpers combined to 10,385. Indexing imports alone took 222 ms
at 1,600 specializations, against 77 with both indexes. Rebuilding
the reverse index after each new resolution took 201 ms when all
1,300 specializations first appeared in bodies, versus 91 updating
it in place. On the merged project there were eight additional
tracked constructions and the native median was 1,340.76 vs
1,340.61 ms.

Reused the incremental compiler test to change a renamed import
between unrelated unions with the same variant names and restore
it after a diagnostic. Compared 576 more module combinations to
the earlier fresh compiler including check, inspection, diagnostics,
exact output and 284 successful program results. The 168 qualified
name cases, compiler fixtures and editor comparisons also agreed.

## Follow the candidate edges when covering alternatives

Type inference and the implementation overlap check both require
a distinct supporting term for every fixed alternative. Instead of
searching every term's list for each value, follow the existing
term-to-value edges. Prefer a free choice, then try to move earlier
matches along an augmenting path. This step checks feasibility only.
The solver still tries candidates in its original order. Share its
coverage bookkeeping between both checks and keep a boolean per
fixed value, so a branch can recognize repeats in constant time.
Two open sets can still collapse on either side.

Wall times in ms for a 330-member receiver with one method, four
rotated checks after three warmups, were

| Query | Before | After |
| --- | ---: | ---: |
| Ambiguous generic substitutions | 217.28 | 182.04 |
| Generic bound, first witness | 119.09 | 101.71 |
| Overlapping generic implementation | 74.08 | 52.74 |
| Overlap with one variable | 39.04 | 39.46 |
| Single variable with distinct item types | 15.63 | 15.56 |

Batches of 400 calls with nine choices ranged from 19 to 29 ms,
changing by at most 0.35 ms. A diagnostic compared the two matching
algorithms on every graph up to four terms by four values against
an independent exhaustive search, then on 16,000 larger random
graphs. All 90,963 results agreed at each of three optimization
levels. Another 600 implementation pairs covered fixed and open
sets with bounds, tuples, records and repeated terms. Fresh and
incremental inspection, diagnostics and emitted binaries agreed
including 257 overlaps. The reused compiler test exercises a
required displacement, missing support, extra terms and independent
branches.

## Index generic requirements during alternative search

A wide union repeatedly scanned the entire generic list at every
positional step. Testing argument evidence also walked each nested
type for every unbound variable, once per possible pairing. Keep a
name set and the exact variable dependencies of each bound and item
of evidence for the duration of a search. Build this index only after
a set constraint survives, and only above four variables. Solving a
positional probe now returns feasibility directly. A nested alternative
still needs a complete solution under the same constraints.

Four rotated warm SDK checks per case on the previous coverage change
and the version with indexed requirements gave these medians in ms.

| Case | Before | Indexed |
| --- | ---: | ---: |
| 330 ambiguous terms | 198.39 | 61.33 |
| 75 variables with the same trait bound | 28.53 | 17.22 |
| 76 argument types supplied as a tuple | 81.46 | 15.04 |
| Same tuple with one contradictory type | 79.33 | 15.75 |
| Each argument wrapped in another generic | 326.70 | 17.10 |
| 150 calls with four wrapped arguments | 18.77 | 18.54 |
| 150 calls with seven wrapped arguments | 31.30 | 24.59 |
| 150 calls with sixteen wrapped arguments | 179.26 | 61.76 |

A dictionary keyed by each constraint's spelling took 38.12 ms
against 33.29 ms using the fixed order of the checks at 128 wrapped
arguments. On the ordinary merged project the native medians were
1,342.25 and 1,344.56 ms and the extra state field cost about 69 KB
over the whole build, with no additional tracked constructions.
Kept the ordinary positional path free of dependency collection.

Covered a nested set with a bound on a variable determined by another
term and a separate change in evidence. Compared 762 ordinary and
nested cases plus 520 wide receiver cases through 34 terms with the
prior fresh compiler. All diagnostics, inspection and successful
binaries matched with and without reuse.

## Join only the slots written by a branch

The effect checker read 394,502 slot values at branch joins on the
merged project. It merged callable leaves into just 12. An index of
all callable slots made the ordinary case cheap but kept revisiting
unchanged callbacks. Tracking a set also cost 33,851 constructions.
Instead log writes that add, replace or clear callable leaves in
either arm, including nested branches. Save the incoming slots on
the first write. An arm that only reads variables now leaves the slot
array unshared. Keep access checks, pending loans and source order,
including the zero-iteration alternative of a loop.

Also share the initial empty local value, avoid detaching a slot
table to store the same empty state, and project place and source
fields independently. On main this removed 73,422 constructions,
from 6,372,296 to 6,298,874, and about 2.4 MB of estimated payload.
The two middle Wasmtime times in four rotations moved from
1,344.68 / 1,346.72 to 1,299.01 / 1,302.96 ms.

SDK check medians for functions with 1,450 operations, four warm
samples after three warmups, in ms

| Input | Before | After |
| --- | ---: | ---: |
| Bind one callback selected by each branch | 131.27 | 29.28 |
| Bind an integer selected by each branch | 46.27 | 34.26 |
| Write locals conditionally | 40.50 | 21.40 |
| Bind callbacks without branches | 14.90 | 15.20 |
| Write integer fields | 21.21 | 19.98 |
| Write callback fields | 19.18 | 19.67 |

At 1,700 conditional callbacks, deferring the snapshot took 35.06
vs 43.76 ms with the write log alone. Checked 780 combinations of
nested branches, loops, direct writes, mutable arguments, holder
fields and handlers against the prior compiler. The 240 successful
programs ran and their exact binaries agreed. The existing SDK test
now edits the first write in a nested else arm, checking detection
of an unhandled effect and recovery to both handled and pure code.

## Deduplicate effect events in their original order

Checking 870 branches that each invoke one of two callback arguments
took 375.88 ms. Every new effect event scanned all preceding events
for a duplicate. Keep a separate membership set keyed by the complete
event. Preserve the ordered array used by both convergence and
diagnostics. Reset both access and event membership when rebuilding
the inputs to a call-site query.

Four rotated warm SDK checks measured 22.03 ms with a fresh set per
frame and 22.28 ms sharing empty access and event sets until a write.
At 430 branches the corresponding times were 97.28, 13.03 and
12.81 ms. A separate trial that stayed linear for the first eight
elements at 770 branches took 22.65 vs 22.73 for a set throughout.
Sharing empty initial values saved 2,823 constructions over fresh sets,
1,163 compared with the previous compiler. Checked 360 programs using
repeated effects, nested calls, callback masks, recursion and mutable
loans. All 224 runnable programs and 136 expected failures agreed
with the previous compiler. Comparisons also covered 495 template
and effect combinations, 132 successful.

## Stop retention at the last protecting snapshot

A value passed through a local, a call and a closure used to carry
retention all the way back to the original alias. A required snapshot
already protects its own consumers. When it is removable, those
consumers either observe the value or take their own snapshot. Stop
that edge at the snapshot in both cases. Still protect any unstable
input at its original evaluation point. Collect the local definition
map on its first lookup, including writes on loop back edges.

On the merged compiler input this reduced calls to the runtime copy
helper from 15,030,822 to 11,701,011. The extra IR rewrites cost
11,443 instrumented constructions on their own. Deferring definitions
recovered 8,757 of those, leaving 6,300,397 and a slightly smaller
payload estimate. Three rotated native samples gave medians of
1,302 ms before, 1,210 with the shorter paths, 1,296 with deferred
definitions alone and 1,206 combined. Five rotated V8 processes gave
172.56 vs 171.73 ms full and 2.25 vs 2.22 edit on the frozen input,
269.55 vs 269.31 and 2.71 vs 2.68 on the merged input. The median
pre-link peaks were higher in this set (596,096 vs 676,032 KiB frozen,
678,848 vs 746,272 merged), opposite to the initial three runs.
Use the full regression runner to judge peak memory.

The storage fixture checks both the removed alias and retained capture
by source span. Compared 395 functions at three inputs across all
three optimization levels on V8 and Wasmtime, including overlapping
arguments, mutable projections, staged defaults, recursive calls and
deferred reads. Also compiled three compiler trees against four
runtime objects and ran each resulting compiler on a nested array
program using the runtime format appropriate to that tree. Public
inspection and diagnostic comparisons include 538 conformance inputs
and 720 editor requests.

## Borrow checked elements when the array remains stable

A checked read implicitly copies mutable elements. Give that snapshot
a destination in the same retention graph as explicit copies. Check
the array's origin, looking through a direct copy because immediate
indexing may drop the copy of the receiver too. Keep the element
snapshot for a mutable origin or an escaping result. A read marker
on the optimized instruction leaves the check, panic site, evaluation
order and source operation intact. Both the inline load and older
runtime path respect it. Share the marker for the common empty data
case. Allocating it each time added another 13,386 constructions.

On the merged input this removed 947,928 runtime copies. The compiler
now executes 6,308,554 instrumented constructions, up 8,157, with
0.87 MB less estimated payload. Five rotated native timings gave
1,207 vs 1,185 ms. Four V8 rotations gave 268.77 vs 265.63 ms merged
and 170.92 vs 172.72 frozen. Edits were 2.74 vs 2.65 and 2.28 vs
2.20 ms. Median pre-link peaks fell from 679,520 to 642,944 KiB
and 610,384 to 490,624 KiB in this set.

Reused the collections fixture to check borrowing for an array of
records containing mutable arrays, the mutable owner counterexample
and the exact panic span. Repeated the 1,185 alias cases per level
on both engines and the four-runtime compiler checks. Looking
through the immediate copy on already stable values saved 25,611
more copy calls than rejecting every copied array. Classifying
computed indices separately saved only another 2,508, so retained
the simpler conservative rule.

## Mark known collection snapshots directly

The record projection already knew which concrete types own storage
that detaches on a write. Reuse the same classification for explicit
copies of that exact type. A new private runtime helper marks an
unshared object and returns it. An already marked byte buffer keeps
its tail state. Earlier runtime objects, unoptimized functions and
unknown or converted types still use the general copy path. Kept
the count and span of each instrumented snapshot.

3,428,272 calls on the merged project now skip the generic helper.
In five rotated native samples the ordinary build improved from
1,178 to 1,148 ms. Extending this to implicit copies on insertion
and extraction gave 1,150 ms and more emission paths. Testing for
arrays in the general helper instead cost 1,190 ms vs 1,179.
In five V8 rotations frozen and merged builds were 171.56 vs 171.39
and 266.09 vs 264.92 ms. Edit medians were 2.20 vs 2.29 and
2.70 vs 2.86 ms. Peaks were 488,704 vs 492,832 and 695,728 vs
751,424 KiB. The emitted compiler shrank 1,258 bytes. A change in
growth points for the final binary added about 1.31 MB of temporary
bytes on the merged project.

For 262,144 snapshots of an array, a table and a buffer, V8 took
1.78 vs 1.39 ms, Wasmtime 23.20 vs 20.48. With an intervening
element update on each iteration V8 took 1.65 vs 1.44 ms, Wasmtime
9.72 vs 7.64. Both improved with post-link as well. The storage test
checks the helper on an escaping capture. Repeated the alias suite
and buffer comparisons through 4 MiB on both engines. Each older
runtime produced byte-identical output from both compilers.

## Read table data and cached string hashes at the probe

Use the same table payload expression in the general accessor and
direct integer and string probes. After the dynamic key type and
empty table checks, an existing string hash needs only a field read.
Retain the original byte walk on a miss and the zero hash remapping.
Test the full key on every hash match. Checking reference identity
again at the probe or comparing underlying byte offsets separately
added work. Inlining the hash mixer too made little difference.

On Wasmtime, 262,144 successful and unsuccessful string queries took
8.85 vs 7.79 ms, integers 2.42 vs 2.07 and empty misses 1.66 vs 1.36.
V8 took 2.63 vs 2.65, 0.89 vs 0.91 and 0.34 vs 0.34. Release results
were close on both hosts. Seven rotated native builds of the merged
compiler with the direct probe took 1,147 vs 1,149 ms. Kept this
for the repeated lookup case. A separate sequence of 262,144 mixed
insertions, reads, deletes and snapshots included empty, non-ASCII,
combining and long common-prefix strings as well as signed integers.
Both engines with and without post-link matched the 214,548 hits
computed independently. Ordinary builds took 13.49 vs 12.87 ms on V8
and 57.94 vs 55.59 on Wasmtime. Repeated the compiler, editor and
older-runtime comparisons and the alias stress tests.

## Decode unsigned lengths and positions with integer shifts

The shared Wasm reader multiplied the payload of each byte by a power
of two. The fifth-byte guard already rejects overflow. Shift the payload
into place and convert the result back to unsigned after the final byte.
On 1,000,008 values of mixed widths (2,689,623 bytes), 20 alternating
samples took 11.02 and 5.29 ms per pass. Checked each result against
the encoded number and tried all 256 final bytes after four continuation
bytes. Two library tests cover consecutive values, high bits, padding,
truncation and overflow.

This also reduced retained memory in a trial moving declaration
locations in bulk. Three independent analyses kept alive in one
process added 2.93 MB each on the merged project before and 2.58 MB
after. With 20,000 documented declarations the averages were 7.19
and 5.87 MB. Those diagnostics use explicit collections outside
the timed runs, and include V8 heap and array buffers.

## Read arrays of strings at one depth

The JS host previously constructed a diagnostic path and a new
cursor for every element in a projected array. For primitive strings
the depth is fixed. Check it once at the first element of a nonempty
array. Each element still has to be a string without unpaired surrogates.
Use its actual index in the error. In a trial transferring a full
declaration index with 38,857 string fields, 36 replays of the host
projection took a median 5.48 ms before and 4.23 ms after. Added
coverage for empty arrays, supplementary characters, both kinds of
unpaired surrogate and a non-string element. All 81 JS host, SDK
and integration checks passed.

## Project full declaration indexes in columns

The merged project returns 5,551 declarations in 155 files. Replaying
the JS projection of the session result took 10.99 ms on the ordinary
path and 4.34 ms with string references and a byte column for the
two UTF-16 spans and flags. The SDK uses this optional entry only for
a complete index. Existing sessions can transfer a few changed rows.
The previous entrypoints and the SDK's published result shape, key
order and immutability remain intact.

* Eleven samples rotating the two compilers in a process took 176.15
  vs 166.71 ms to check the merged input and 267.03 vs 262.12 ms to
  compile. Checks on the frozen input took 118.75 vs 113.15 ms and
  6,000 documented functions took 45.92 vs 38.42 ms.
* Retained analyses averaged 2.71 vs 2.58 MB on merged sources and
  6.36 vs 5.87 MB for 20,000 functions. An earlier design encoding
  every string into the byte stream kept 3.54 and 11.04 MB. A trial
  interning string content increased the historical peak from about
  499,200 to 605,120 KiB. Keep guest strings shared by reference.
* The compiler-only gate passed at 488,720 and 711,664 KiB. Four
  separate paired repeats before post-link had medians of 831,496
  vs 598,584 KiB on merged input but 493,976 vs 604,864 KiB on frozen
  sources. Other repeats reversed both comparisons. In separate
  traces the third full build could end a collection at about 63 or
  105 MB on the frozen input. Keep the time and retained-size savings
  separate from any claim about stability of process peaks.
* Reproduced the bootstrap. Passed 1,320 compiler and conformance checks,
  81 host and SDK checks, 311 inspections and 720 editor requests.
  With reuse enabled and disabled the new and prior stages agreed on
  538 diagnostic results, serialized analysis objects and 84 compiled
  binaries. Also checked malformed rows and declarations after long
  CRLF documentation containing supplementary characters.

Two separate syntax experiments saved 53,038 and 14,225 constructions
by leaving leaf expressions or every record in a flat list. After
collection the full retained session grew from 66.97 MB to 72.88 or
75.67 MB. Native builds took 1,147.46, 1,147.59 and 1,241.70 ms.
Kept the original archive.

## Share dispatch searches within a witness pass

Each dynamic call searched all available receivers independently.
For an identical requirement, trait, checked prefix and sequence of
binding names and values, reuse the already resolved table. Continue
from its cursor if more witnesses appeared. The map is local to one
pass, and diagnostics turn off sharing. Sites retain their original
positions and indices in the public inspection.

Generated 400 receivers each implementing two methods and used all
400 in main. Four rotated samples with 400 different call sites for
one method went from 73.49 to 20.14 ms to check and 131.91 to 83.88
ms to compile. Alternating the methods took 74.50 vs 20.35 and
140.50 vs 85.91 ms. One site with 400 receivers took 17.72 and
17.69 ms to check. Verified identical bytes and execution at 80,
240 and 400 receivers for all three shapes. The public artifact
still lists the targets per site, so its size grows with both axes.

Exercised generic methods in an existing fresh vs cached test.
Changing the receiver set preserves distinct method specializations
and repeated entries. Bootstrap, 1,320 compiler and conformance
checks, 81 host and SDK checks, 538 diagnostic results, 84 binaries,
311 inspections and 720 editor requests passed.

## Index dense witness rows in the linked runtime

Runtime dispatch searched the name and target pairs from the end.
Index by the difference from the lowest token if a site has at least
64 entries and the direct array, including its two header words, fits
in the original pair count. A zero marker distinguishes a dense row
from a nonempty type name. Zero also denotes a hole or an out-of-range
lookup. This permits the resolver to keep searching through a wrapped
trait. The compiler only switches the private representation when
linking an object that supplies the extended reader. The public
artifact keeps the same targets and spelling order.

An initial trial for eight or more witnesses raised V8 time for
16 witnesses from 4.31 to 5.95 ms. The final threshold preserved the
original bytes at 2, 32 and 63. With 262,144 calls rotating through
128 receivers, 11 V8 samples and 9 native samples gave these medians
in ms.

| Engine | Voyd before | Voyd after | Release before | Release after |
| --- | ---: | ---: | ---: | ---: |
| V8 | 12.54 | 7.77 | 10.50 | 6.84 |
| Wasmtime | 65.83 | 24.53 | 24.24 | 16.59 |

At 256 receivers the same Voyd tests went from 19.51 to 7.87 and
105.56 to 24.07 ms. Repeatedly choosing only the final receiver
already took one comparison. On V8 that case took 3.71 vs 3.80 ms.
The linked module at 256 receivers shrank by 457 bytes.

Combined dense and ordinary sites and a receiver mismatch in
the emitter fixture. An additional matrix of both stages and runtime
objects covered packed, interleaved and sparse keys, instrumented
modules and all three optimization levels. Verified 204 builds,
18,468 V8 calls, the failing receiver at each build and 4,131 native
calls in 39 modules. Bootstrap, 1,320 compiler and conformance
checks, 81 host and SDK checks, diagnostics, public artifacts,
inspections, four older runtime objects and editor requests passed.

## Decode repeated public dispatch maps once

A 480-site compiler profile attributed a quarter of sampled time to
decoding and freezing metadata. The public format repeats the complete
witness map at each site. When the first large map repeats in a
multi-megabyte section, parse each enclosing site and its final targets
separately. An exact match in this same section can reuse a frozen map.
Nested values with misleading delimiters still use full JSON parsing.
No entry is kept in a process-wide string cache.

| Sites and receivers | ABI bytes | Decode ms before / after | Retained MB before / after |
| --- | ---: | ---: | ---: |
| 100 | 479,280 | 0.62 / 0.61 | 0.64 / 0.65 |
| 400 | 6,237,582 | 21.16 / 5.65 | 15.99 / 0.96 |
| 650 | 16,087,963 | 58.46 / 13.16 | 31.15 / 1.48 |

Used 27 alternating decodes of distinct module handles, then kept
four results from each reader for a separate heap probe. Trying to
detect repeated maps even on small inputs added 0.17–0.28 ms on
three ordinary 1.27–1.41 MB sections. At the 2 MiB cutoff their
medians returned to within 0.1 ms. With 650 sites a complete compile
took 187.53 vs 142.80 ms. Caching the serialized JSON in the compiler
as well made little consistent difference, so kept the emitter simple.

Compared the readers on 625 accepted and 431 rejected large inputs
including broken separators, duplicate keys, Unicode and nested
values. A smaller-fragment trial agreed on 1,968 accepted and
1,368 rejected inputs. Added host coverage for repeated and different
maps, freezing, session edits and corrupt data. All 82 host and SDK
checks and the inventory passed.

## Reuse read-only array literals

The compiler builds arrays of operation names and small lookup tables
at many of their uses. Inside the existing snapshot walk, consider
nonempty literals composed solely of primitive and String constants.
Borrow a pooled value where the destination is read-only, or when a
function consists entirely of the literal. The existing write barriers
detach the shared value for mutable callers. Each such site costs a
pool slot and a null check. Its first evaluation retains the array for
the life of that instance. Keep instrumented builds on the ordinary
allocation path. Older runtime objects need no changes.

The unconditional prototype cut constructions on the merged compiler
from 6,307,518 to 6,173,328. It also forced a detach when initializing
and immediately updating an array, raising 262,144 integer updates
on V8 from 0.94 to 2.10 ms and String updates from 1.88 to 4.71 ms.
Limiting sites by their consumers yielded 6,174,144 constructions
and reduced estimated payload from 247.22 to 243.32 MB. Linked size
rose 1,447 bytes. Repeated reads from an eight-string array returned
by a function took 0.36 vs 1.31 ms on V8 and 1.96 vs 7.60 ms on
Wasmtime. The direct integer write loop took 0.96 vs 0.98 ms, String
writes 2.03 vs 2.01 ms on V8. The native self-compile was within 0.2%.

The fixed point, 1,320 compiler and conformance cases, SDK, host and
editor checks passed. The old and new compiler emitted identical
binaries with four prior runtimes on three input trees. Ran 208
fresh vs cached comparisons mixing both compiler and runtime versions,
including arrays of 10,001 and 20,011 elements and repeated moves
over slot-width boundaries. Checked 720 calls involving literal arrays
and 1,770 more mutation and alias calls per configuration across
three levels on both engines. The suite exercises writes through
aliases, values returned by repeated calls and edits shifting a later
slot. Fresh and cached compilation also agreed for 576 generated
programs.

The three-round frozen regression measured 165.35 ms full and
2.20 ms edit. Process peaks of 699,488 and 897,600 KiB failed both
memory checks. In five separate V8 collection traces, peak varied
from 474 to 493 MiB. Collections during builds four and eight went
from 276–280 to 61–63 MiB. The memory difference between diagnostic
and regular runs remains a reason to pursue structural savings.

## Delay compound type and key method setup

When the next token cannot extend a type with a union or intersection,
return the first type before constructing a list. In key resolution
wait until a declaration has the right trait before applying it to
the receiver. Build the one or two matching equations together.

This removed 41,594 and 40,760 constructions respectively. The combined
merged estimate fell from 243.32 to 241.22 MB. Checking 8,000 simple
documented functions took 52.63 vs 54.91 ms. Compiling 4,000 took
42.59 vs 42.26 ms and checking the merged compiler took 169.76 vs
167.40 ms. Starting text joins at the first element instead of the
empty string saved no additional allocations. Left it unchanged.
A separate trial skipping syntax packing in one-shot builds took
261.55 vs 258.48 ms with 877,584 vs 626,336 KiB on the merged input,
and 561,888 vs 486,080 KiB frozen. Keep the packed bodies.

Bootstrap, compiler, conformance, SDK, JS host, editor, inventory and
inspection checks passed. All 538 diagnostics and 84 binaries matched.
Compared 272 type inputs, including malformed continuations, with
both compilers and both cache modes. All 96 successful examples had
identical binaries and the other diagnostics also matched.

## Index wide field layouts and detect repeated labels once

Build the first matching field position as part of publishing a type
with at least 24 fields, including its final recursive definition.
The layout array remains authoritative. The inspection format is
unchanged. Initializers and calls share the same check for the first
repeated nonempty label. Small lists need no auxiliary data, large
lists use a set. Report a duplicate when that item is reached, so an
earlier type error still wins. A spread can override a prior field
without introducing an explicit label.

Checking a declaration with 6,000 fields took about 10 ms. Adding
one initializer raised that to 159 ms before and 15 ms after. A spread
and a local override took 265 vs 16 ms. An anonymous record took
43 vs 14 ms. At 3,200 fields, indexing the layout alone took a spread
from 101 to 20 ms, adding the label change took it to 12 ms. Reading
each field into a distinct local still took 118 of the original 191 ms.
Profiling traced most of this to searches for local variables.

The merged project emitted identical bytes with 1,094 fewer
constructions. Checked both cache modes against the previous compiler
on 192 generated programs. The 112 successful cases had identical
bytes. Diagnostics and analysis also matched, including spreads over
private fields, missing names, conflicting labels, structural aliases
and generic layouts. Added a cached edit that reverses the fields and
checks a duplicate across a spread. Bootstrap, compiler, conformance,
SDK, host, inspection and editor tests passed.

## Bind wide calls in argument order

With 4,500 labels supplied in reverse, argument binding, declaration
validation and call application each used over 20% of CPU samples.
Check parameter and label uniqueness with the first-duplicate helper
and keep their original diagnostic precedence. For a long reordered
tail, link arguments of each spelling in source order. This also
handles repeated empty labels. Invert the selected mapping once for
wide calls so argument evaluation and defaults retain their respective
source and declaration orders. Only a later default needs the earlier
names in its temporary scope.

A final record can fill every remaining named parameter. Match against
the set of available labels, checking positional counts first. Building
the set even for incompatible positional counts added 12,457
constructions. With the precheck the whole change saved 6,985
constructions and about 0.32 MB on the merged input. Its binary
remained identical. On 2,300 reversed labels, checking dropped from
40.85 to 11.46 ms, and from 39.93 to 11.92 ms with a final default.
At 6,000 labels grouping a record further improved from 64.01 to
23.22 ms, and from 63.97 to 24.70 ms with an object constructor.
Repeated full timings on the merged input were 256.26 vs 259.29 ms,
frozen 165.19 vs 164.20 ms. The frozen memory peak remained high at
654,944 KiB in the short comparison.

Both cache modes agreed with the preceding compiler on another 500
combinations of named, positional, grouped, overloaded and indirect
calls, and 511 generated initializer and argument cases. All 667
successful programs produced identical bytes. Added direct and grouped
calls with 32 side effects and a dependent default to the edit test.
The bootstrap, integration, compiler, conformance, inspection, editor
and inventory checks passed.

## Bound the cost of extending a large scope

One name lookup walked every preceding local on a miss. Branches and
trial calls could also retain the entire array across an append.
Keep the newest 64 bindings in a short tail and index full pages in
declaration order, preferring the last spelling. The page number's low
bit selects how far to look back on a miss. Cap each interval at eight
pages. An uncapped search took 105 ms for 24,000 bindings vs 114 capped,
but sealing the same boundary in 600 nested scopes took 46 vs 27 ms.
Scanning separate indexes for every page took 171 ms in the long case.

Keep slot types in append-only chunks of 128. Scopes restore names,
refinements and callable aliases together. A reset of a narrowed type
changes only the affected page. Pass the write log alone to the merge
collector. A single growing name dictionary improved straight-line code
but more than doubled estimated allocation volume in 3,700 branches.
An undo log and a separate numeric-peer shortcut added little after
paging. Using a queue for both tables added 198,000 allocations on the
merged compiler.

| Program with 3,400 bindings | Before (ms) | Paged (ms) |
| --- | ---: | ---: |
| Ordinary arithmetic | 69.07 | 20.56 |
| Choose a callback | 110.43 | 30.01 |
| Call one of two callbacks | 177.81 | 64.11 |
| Choose a local or an increment | 137.37 | 34.24 |
| Choose a callback result or a numeric literal | 152.86 | 47.77 |

Checking 6,000 field reads took 122.35 vs 20.65 ms. Estimated volume
for 2,200 callback choices fell from 51.68 to 25.92 MB. The merged
input went from 6,083,711 to 6,079,481 allocations with a 0.09% rise
in estimated payload. A capped prototype measured 272.23 vs 272.98 ms
on the merged input in V8 and 1,168 vs 1,173 ms on Wasmtime. The
benefit is in large functions.

The bootstrap fixed point, compiler and conformance tests, integration
tests, inspection, editor and inventory checks passed. Updated the
checker cleanup fixture to use the binding API. The SDK edit regression
exercises a narrowed variable on a full page, a loan and an early exit.
Compared 274 generated programs in both optimization modes with fresh
and reused sessions, including scope exit, shadowing, errors, captures,
loops and parameter lists. All 1,096 comparisons agreed. The separate
1,001-parameter SDK failure also occurs on the merged baseline and is
tracked in [V-546](https://linear.app/voyd-lang/issue/V-546).

## Limit type refinements and write tracking to relevant bindings

Store the declared type with the binding, including lifted captures.
An earlier version walked the whole scope to find the original slot
for each mutable local on each loop entry. For boolean tests, resolve
only the names in `is` tests under conjunction, disjunction and
negation. Visit the resulting indices in declaration order. The
existing rules for short-circuiting and interfering writes still
decide which variants survive.

Track the first mutable refinement or known callable as a lower bound.
Restore it with the path. Log writes during paths that need replay,
including loop previews and delimited bodies. Only borrowed closures
need to report writes from paths that have already returned. Compare
spans directly in small logs and use a set for a large merge once
many distinct writes have accumulated. A paged queue also limited
copying but added 45,429 constructions on the merged input.

| Body | Previous (ms) | Updated (ms) |
| --- | ---: | ---: |
| 400 small loops each with a new mutable local | 207.68 | 11.53 |
| 400 conditional assignments to distinct union locals | 36.19 | 10.69 |
| 1,800 tests of one name | 70.77 | 21.08 |
| 1,800 tests of two names in reverse declaration order | 109.58 | 33.69 |
| 1,800 negated disjunctions of type tests | 105.10 | 29.27 |

In isolation, 1,150 writes merged from a single branch took 56.93
vs 12.50 ms. Restricting the lifetime of the write log took estimated
allocation volume for 2,800 conditional assignments from 110.69 to
30.41 MB. The merged compiler input went from 6,079,481 constructions
and 241.10 MB to 6,050,352 and 239.53 MB. The write-log prototype
took 1,156 vs 1,172 ms on Wasmtime for that input.

Compared 994 conditions in each optimization mode, 274 scope programs
and 60 large branch and loop merges using both cache modes. All 4,644
comparisons agreed with the prior stage. The bootstrap, compiler,
conformance, integration, inspection, editor and inventory checks
passed. The SDK edit regression now tests a compound condition with
the subjects in reverse declaration order.

## Store a single instruction label or type without its own array

The three frozen rounds after flow analysis took 164.78 ms full,
2.22 ms for edits and 1,285.73 ms for post-link. Both memory checks
still failed at 584,976 and 824,736 KiB. In separate forced-collection
diagnostics the frozen input held 33.7 MB at declaration indexing and
57.1 MB at effect checking. After linking a reusable session held
49.6 MB. Omitting the archived instruction columns in a throwaway
build left 40.3 MB. Extra metadata alone accounted for 4 MB.

Use a layout word with an eight-bit arity and either the slot or an
index into a column of singleton labels and types. Unusual metadata,
literal bits and wide instructions retain the full original record
without its children. This is private to the checked snapshot. Rebuild
the same typed instructions for inspection and full links. An uncached
compile does no packing.

* The retained session measured 46.2 MB, down 3.4 MB. The high point
  at emission after a check moved from 64.6 to 62.4 MB. Checks followed
  by full links and two edits reproduced both project hashes. Reversing
  compiler order did not reproduce a large apparent timing win. In the
  reverse run the merged check was 252.69 vs 252.51 ms and full link
  134.25 vs 132.53 ms. Do not infer a general speedup.
* A trial with the same encoding raised the frozen median peak from
  586,032 to 609,960 KiB but measured 578,080 vs 574,600 KiB on the
  merged project. A separate syntax experiment packed the span offset,
  length and arity into one word. It saved another 1.8 MB retained, but
  recreated 121,387 objects and took the combined merged peak to 734,808
  KiB. Dropped it and two other range widths.
* Compared checks, repeated inspections and full compilation from the
  archive against a fresh SDK on 134 extra programs, including arities
  255, 256, 257 and bodies wider than 1,000 instructions. Expanded the
  existing cache test at the first wide arity. Passed bootstrap, compiler,
  conformance, integration, parity, inspection, editor and inventory checks.

## Pass mixed record fields through private calls

The previous frozen run with the packed checked layout measured
580,784 and 820,864 KiB. Both checks still failed. Full and edit time
were 165.62 and 2.35 ms.

Allow immutable String, Bytes and StringSlice fields in a private
group of producers and consumers that already qualifies for direct
field passing. Escaping records, mutable places, continuations and
public signatures keep the existing representation. Use flat vectors
for the type, component parent and flags. Store the negated size in
a root entry and join the smaller component to the larger one.

* At 262,144 calls the reordered text, number and flag loop fell
  from 0.535 to 0.245 ms on V8 and 2.121 to 1.010 ms on Wasmtime.
  Release measured 0.920 vs 0.326 and 1.380 vs 0.736 ms. A window
  with four fields fell from 3.743 to 2.735 ms on Wasmtime and a
  byte view from 2.351 to 1.349 ms. V8 changed little for those two.
* A generated input with 600 mixed conditional producers shrank
  from 1,682,511 to 1,634,617 bytes but took 77.61 vs 70.35 ms to
  compile. Exported records and the scalar controls kept their size.
  The merged compiler needed 15,477 fewer allocations. Three rotated
  V8 rounds took 256.06 vs 259.53 ms on main and 164.49 vs 168.81
  frozen. Five native samples gave 1,152.22 vs 1,167.27 ms. Keep the
  small extra compile cost for the recurring execution savings. A
  minimum type length filter and early classification exit gave no
  clear improvement.
* Checked 816 generated programs with 1,632 compilations and 1,224
  executions. Rechecked public inspections, invalid edits, historical
  runtimes and the bootstrap fixed point. The compiler test exercises
  reordered construction and all three reference types in one fixture.

## Retain resolved effect rows with rare instruction data

The mixed record gate ran in 167.81 and 2.33 ms with peak usage
593,392 and 822,000 KiB. Storing labels, type arguments and effect
rows together saved 1.7 MB before linking the frozen input but added
40,595 allocations on main, raised its peak from 569,440 to 727,696 KiB
and required changing 137 uses. Moving just the effect array saved
1 MB but introduced nested snapshot work. Native took 1,199.68 vs
1,162.13 ms. Unrolling expansion of one to three syntax children
also failed to improve either time or allocations consistently.

Use the same resolved spelling as function signatures for the rare
row. Ordinary instructions share a closed row without a mutable
child. Only the effect walker and public inspection need the array.
Retain the difference between an absent effect limit and a closed
one. Evaluate open rows and nested generic arguments as before.

* Four interleaved V8 runs with the spelling prototype measured
  585,744 vs 481,600 KiB and 168.91 vs 168.37 ms on the frozen
  project. On main they measured 569,776 vs 579,096 KiB and 259.54
  vs 258.37 ms. Wasmtime measured 1,156.68 ms. With the row accessors
  in place another frozen run gave 480,344 KiB and 168.08 ms.
* Retained heap during frozen effect checking fell from 57.1 to
  56.1 MB. On the merged input the allocation estimate dropped by
  1.26 MB. The count increased by two. Bootstrap, 1,402 tests, all
  538 diagnostics and 84 binaries, inspection and editor comparisons
  passed. Compared 180 additional adapter signatures, including
  open, duplicate and nested generic effects. All inspections and
  diagnostics matched and all 99 successes produced identical bytes.

## Fit the record layout index beside the object flags

The regular frozen regression after sharing effect rows passed all
21 checks at 475,296 and 704,752 KiB, 166.92 ms full and 2.13 ms
per edit. Unchanged thresholds apply.

Testing 400,000 WasmGC objects of each shape showed that replacing
the layout word by an unsigned half word saved eight bytes on a
file and two coordinates, a token and a syntax node. Encode the
same field order in the runtime and every concrete subtype. Bound
the private layout table to 65,536 entries. Lookup remains available
at capacity and a new order goes through ordinary key and value vectors.

* The prototype saved 1.4 MB of live heap on the frozen input and
  1.9 MB on main. The estimated construction payload fell 4.30 MB.
  Four rotated runs measured 480,344 vs 469,576 KiB frozen and
  585,224 vs 582,360 on main. One main run still reached 747,120.
  Native main took 1,159.31 vs 1,136.55 ms. Byte-sized boolean fields
  saved only 0.1 MB retained with no meaningful timing change and
  would complicate every typed field access. Left them unchanged.
* Format 4 adds a layout capacity query. A three by three test of
  formats 2, 3 and 4 executed each matched pair with and without
  instrumentation. All six mismatches failed before use. Reproduced
  both runtime objects and both compiler stages. Passed 1,402 tests,
  inspection and editor parity, adapter signatures and public API
  comparisons on 84 changed binaries and 538 diagnostics.
* In two diagnostic builds displaced the first layout index to 65,535
  and 65,533 respectively, subtracting the offset only after reading
  the unsigned field. Both reproduced themselves using the remaining
  one or three layouts. A program with 312 distinct record types,
  two field orders, detached array writes and local mutations gave
  196,560 in all three builds on V8 and Wasmtime, before and after
  post-link.

## Share typed record helpers for repeated field orders

The packed layout index passed the frozen compiler gate at 484,672
and 689,728 KiB and 168.34 and 2.15 ms. The overflow probe exposed
a separate scaling cost. Wasmtime spent 2.27 ms in the 312-type
fixture and only 0.42 ms with most records forced through the
general representation.

Share a Wasm struct and its helper set only with an exact match on
field order, storage lanes, canonical order and snapshot traversal.
Retain the actual type token at construction and read it back from
the receiver when rebuilding a value. Limit the search to eight
candidates with the same first field. Keep the first four separate.
The existing per-type table still finds already registered orders.

* Searching from the second layout reduced code but slowed native
  main from 1,137 to 1,182 ms. Across thresholds two through eight
  main took 1,059 to 1,108 ms and frozen 759 to 778 ms vs 793.
  Four gave 1,075 and 759 ms. V8 full times were within 0.3 ms on
  both projects. Peak medians were 465,968 and 568,768 KiB with
  occasional higher runs. Main output shrank by 13,335 bytes.
* On the 312-type fixture, V8 took 0.168 vs 0.124 ms and Wasmtime
  2.302 vs 0.138 ms. After post-link, Wasmtime took 3.117 vs 0.169 ms.
  Compared 2,352 type and order observations and ran 1,224 additional
  generated aggregate cases. Extended the storage fixture to check
  shared structs and the tag on a rebuilt variant at all three levels.
  Passed bootstrap, conformance, compiler, SDK, host, editor and
  inspection comparisons and all public contracts on 16 changed binaries.

Separately profiled about 65 million calls to record getters on main.
Inlining a checked fast path increased main code by 241,580 bytes and
native setup by 300 ms while moving native execution from 1,137 to
1,135 ms. Caching the current parser token and first stopping position
required changes throughout checkpoint recovery and rollback. V8
full and edit timings stayed within 1 ms and 0.1 ms respectively.
Omitted both experiments.

## Compare scalar records without an erased traversal

For checked equality on one exact record shape with no custom witness,
evaluate the left and right values completely, in order, before testing
their fields. Either side can keep its box when it escapes. Retain the
declared view for wider objects and use ordinary IEEE comparisons outside
a key lookup. Immutable byte spans use the existing range comparison.

* For 262,144 pairs of integers the V8 loop fell from 14.02 to 0.14 ms
  and Wasmtime from 76.53 to 0.17. Records with a string took 19.16
  vs 0.58 and 109.66 vs 1.81 ms. Five mixed widths loaded from an
  array took 38.22 vs 0.68 and 262.00 vs 4.18 ms. After post-link
  the last pair on Wasmtime was 110.19 vs 1.65 ms.
* The merged build made 118,777 fewer constructions. Five fresh rotated
  runs gave 166.76 vs 166.27 ms frozen and 256.76 vs 256.29 ms on
  main. Process peaks were 472,096 vs 471,984 and 568,048 vs 585,920
  KiB. A separate three-run prototype reached 572,416 KiB frozen. Two
  collections during a full build retained 95 and 98 MiB and the next
  major collection fell outside the run. Both versions retained 44.7
  MiB after diagnostic collection with a live edit session.
* Short alternations showed 2.11 vs 2.27 ms frozen edits. Rechecked
  separately in both orders for 950 edits per session. Medians were
  1.36 vs 1.34 ms frozen and 1.89 vs 1.88 ms on main, with reuse
  confirmed for all 7,600 edits.
* Both bootstrap stages and runtime objects reproduced. Passed 1,405
  tests, the public inspection and editor comparisons, 440 generated
  record comparisons with and without cache, and additional checks for
  views, aliases, byte offsets, traps and assignments on the right.
  Only the keys and storage conformance programs changed optimized bytes
  among the 84 binaries. Both executed successfully.

## Walk packed array keys in place

Dispatch once after checking key witnesses, shape and length. Walk
zero-based arrays of numeric lanes or immutable text directly. Wrapped
deques, mixed storage and ordinary boxed numbers retain the general
walker. Share the floating-point rules for NaNs and signed zeros with
boxed numbers, including the distinction between keys and equality.

* A single extended walker increased the release bytecode benchmark
  from 48,383 to 49,451 bytes, outside its size limit. Select a compact
  default, one extra element type, or the combined walker from the actual
  table key types and equality sites. The release benchmark is now 48,243
  bytes. A program comparing just two f64 arrays grew by 56 vs 1,163
  bytes. A small integer dictionary shrank by 142 bytes. The private
  runtime object carries about 8.5 KB more code to make these choices
  available. Previous objects keep their normal walk.
* For 32,768 comparisons of eight f32s, V8 took 5.68 vs 0.64 ms and
  Wasmtime 17.67 vs 3.04. Probing by eight f64s took 10.79 vs 1.43 ms
  and 31.65 vs 4.61. Probing by eight strings took 7.98 vs 1.96 and
  26.41 vs 5.47. The three-round native main medians were 1,077.84
  vs 1,075.83 ms.
* Passed 8,080 executions over ten element types and 56 host inputs
  covering array and nested key equality, mutations, wrapped storage,
  NaNs, signed zeros and custom witnesses. Verified both compiler and
  runtime fixed points, 1,408 tests, all inspection and editor checks,
  and compatibility with earlier objects. All 32 regression checks
  passed in one round at 475,072 / 685,024 KiB and 165.49 / 2.13 ms.

## Recheck sparse syntax fields

Sharing empty token comments saved 1.13 MB in estimated payload on main.
Sharing expression annotations and labels saved 2.31 MB. The former
measured 1,075 vs 1,074 ms on Wasmtime and increased both frozen time
and peak slightly. The latter measured 1,098 vs 1,074 and raised the
frozen peak from 463,392 to 575,488 KiB over three processes. Splitting
the constructors to bypass empty metadata checks still cost 14–15 ms
on Wasmtime. Kept the direct fields.

## Transfer fresh array elements

Use the checked IR's existing freshness test for optimized appends.
An input may already have its own snapshot, or it can be a fresh record,
tuple or collection. A checked read turned into a borrow must still be
protected. Keep the destination lookup, growth and detach order.

* A prototype recognizing only copies and checked reads reduced calls
  to the general copy helper to 6,675,751. Including new records and
  literals took that to 6,627,898. Native main measured 1,079.53 ms
  originally, 1,072.73 with the narrow test and 1,032.15 with both.
  V8 medians on main were 255.19, 256.82 and 255.60 ms.
* For 262,144 appends of newly created records, V8 fell from 3.19
  to 2.24 ms and Wasmtime from 21.67 to 17.85. Results of direct
  calls took 3.20 vs 2.03 and 23.74 vs 19.78. Copying existing
  elements was close on V8 across four alternating trials.
* Compared 1,185 existing alias cases and 1,344 more for mutable
  nested records, explicit reads, field destinations and capacity
  changes at all three levels on V8 and Wasmtime. The two bootstrap
  stages and runtime objects reproduced. Passed 1,408 tests, public
  inspections, editor replay and the prior runtime checks.

## Reuse successful subtype checks in the runtime

Removing a snapshot from the call to `declaration_row` in the parser
changed warm Wasmtime 51.0.0 compilation of the merged input from
1,035.06 to 1,155.18 ms. Restoring it reversed the change. A diagnostic
mutable global selected between these paths with identical instructions.
Both produced the same output. Guest call counts scarcely moved. The
extra time accumulated during checking and emission, well after parsing.

The engine's store uses a subtype cache keyed by the pair of actual
and expected type indices. In this version of the engine the low bits
come from the expected index and the hasher passes them through. Many
concrete records have the same few parents. The order of first use can
affect the lookup cost for the rest of a compile. In a disposable build
of the same engine, mixing both indices before cache lookup gave
652.46 and 653.51 ms on the two paths. This diagnostic involved no change
to the repository's dependencies or to its benchmark configuration.

Use `br_on_cast` to retain the successful typed receiver for the
layout read, ownership check or traversal. A failed projection discards
the pending call arguments and follows the existing path for host
values. Keep the cast object in a local when marking a known collection.
Visit the root once, entering the iterative walk only for pending
siblings. Keep the shared state of consumed buffer tails intact.

Warm compile medians in ms on stock Wasmtime with the same copying
collector, 256 MiB initial heap and a fresh instance per call. Each
result matched the V8 bytes for the same compiler and runtime.

| Input | Before | After | Samples per compiler |
| --- | ---: | ---: | ---: |
| Merged compiler | 1,041.46 | 814.45 | 4 |
| Migrated frozen input | 764.04 | 540.54 | 3 |

The diagnostic switch still showed about 40 ms of sensitivity on the
merged input. With the mixed cache keys the corresponding spread was
under 1 ms. The same diagnostic engine measured 650.43 vs 585.76 ms
before and after this change. These figures are separate from the
standard V8 memory runs.

For 262,144 stores and reads of a nested record the V8 loop took 5.70
vs 4.87 ms and Wasmtime took 43.95 vs 23.21 ms. After release post-link
the respective pairs were 6.65 vs 6.04 and 35.35 vs 20.11 ms. In a
short two-pair V8 run the merged full compile measured 260.69 vs
258.41 ms and the frozen full compile 167.56 vs 166.84 ms.

The two runtime objects bootstrapped. All 538 diagnostic results
matched. With a common runtime the old and new compilers emitted
identical binaries for three compiler inputs, including with the first
version 4 object. Compiler, conformance, SDK and host suites passed.
All nine pairings of the three private formats accepted matching
versions and rejected mismatches. The array, append and return probes
passed 1,185, 1,344 and 1,152 cases per optimization level on both
engines.

## Snapshot concrete records through their preferred layout

An exact-layout probe reached 4,398,733 snapshot calls on the merged
project. Six layouts accounted for 3,972,448 of them. On the most
frequent layout, 2,313,933 of 2,626,235 calls could return immediately
because the record was already shared.

Allocate a snapshot helper on first use. A checked cast keeps host
records and other field orders on the generic path. Read the sharing
flag on the typed receiver. For a first snapshot with up to four
references, mark the owner before any children. Known collections can
be marked directly. Any other child goes to the iterative runtime walk.
This bounds both code growth for wide shapes and stack depth on chains.

| Warm Wasmtime compile in ms | Merged | Frozen |
| --- | ---: | ---: |
| Previous runtime | 814.14 | 557.98 |
| First use | 706.50 | 478.45 |
| Second use | 732.13 | 486.13 |
| Fourth use | 735.55 | 489.71 |
| Ninth use | 744.30 | 486.54 |

These are three-sample medians during development. Delaying the helper
until another static site saved 3,600 bytes on the merged output but
missed hot loops with one site. Expanding every field saved about
11,500 temporary vectors while adding another 2,554 bytes and slowing
the merged compile relative to the four-field limit. Across three
alternating V8 pairs, full builds measured 256.93 vs 255.13 ms and
edits 2.75 vs 2.72 ms on the merged input.

For 262,144 stores and reads of a record with two children, V8 took
7.06 vs 5.19 ms and Wasmtime 27.55 vs 23.89 ms. Post-linked they
took 7.79 vs 6.81 and 23.24 vs 18.39 ms respectively. The release
compiler benchmark grew from 48,239 to 48,331 bytes and the requests
benchmark from 56,011 to 56,038 bytes. The empty program and ray
tracer were unchanged in size.

The shared storage fixture runs both constructor orders and checks
that the emitted snapshot has a direct collection mark and a fallback.
Both bootstraps, the compiler, conformance, host, SDK, editor and
inspection comparisons passed. Diagnostics matched in all 538 cases.
Ten of 84 compiled binaries changed. The alias, append and return
checks passed all 3,681 cases per optimization level on both engines.

## Use the element type when snapshotting an array read

Use the same snapshot emitter for an explicit copy, a checked vector
read that retains its element and a borrowed value entering an array.
The index checks, source marks and choice of transfer boundary stay in
the caller. An erased or mismatched record still has the generic path.

The merged workload eliminated 15,597 temporary two-element reference
vectors. Net constructions fell by 14,893 and the native median over
three warm compiles fell from 706.93 to 690.55 ms. Its output grew
684 bytes. The compiler and requests benchmark sizes stayed constant.

| Nested record loop in ms | V8 | V8 new | Wasmtime | Wasmtime new |
| --- | ---: | ---: | ---: | ---: |
| Chain | 4.86 | 4.65 | 19.31 | 17.19 |
| Chain after post-link | 5.34 | 4.99 | 14.80 | 13.50 |
| Optional | 9.11 | 8.52 | 43.16 | 41.28 |
| Optional after post-link | 8.11 | 7.62 | 30.87 | 28.49 |

The field-order fixture now mutates a record taken from an array and
checks the original owner and child. Both stages and runtime objects
matched. Compiler, conformance, SDK and host tests passed, as did the
editor, inspection and compatibility checks. All 538 diagnostics agreed,
five binaries changed and all three alias probes passed across engines
and optimization levels.

## Transfer fresh direct call results through recursive groups

Reserve a vertex before each frame in the existing retention graph.
Tail calls connect the two result vertices. Any unprotected exit,
including an early return inside a loop, connects to the retention
root. Keep the conservative path for effects and delimited exits.
An elided snapshot carries the freshness fact forward on the call
so that later collection lowering can transfer the element. A mere
immediate read does not confer that fact.

In the shared fixture, mutating two fresh tables previously copied both
backing stores with either optimizer. Now neither store is copied.
The unoptimized control still makes both copies. A second recursive
case can return a borrowed source early. Mutating its result preserved
the original on either path.

| Mutate returned value, ms | V8 | V8 new | Wasmtime | Wasmtime new |
| --- | ---: | ---: | ---: | ---: |
| Nested field | 4.87 | 1.90 | 16.58 | 7.34 |
| Through forwarding calls | 5.18 | 2.27 | 18.20 | 7.46 |
| Array element | 2.65 | 0.89 | 9.52 | 4.95 |
| Dictionary | 1.66 | 0.90 | 3.74 | 2.53 |
| Nested field after post-link | 6.30 | 2.68 | 13.54 | 4.54 |
| Through forwarding calls after post-link | 6.38 | 2.88 | 14.90 | 5.01 |
| Array element after post-link | 2.92 | 0.78 | 6.69 | 2.77 |
| Dictionary after post-link | 1.68 | 0.98 | 2.88 | 1.83 |

The dictionary used 16,384 iterations with initial capacity 32. The
other loops ran 262,144 iterations. The merged compile saved 7,889
constructions and an estimated 0.98 MB. Three V8 pairs on this change
during development gave 250.52 vs 249.79 ms full and 2.66 vs 2.66 ms
editing. Returning a value into a read-only array can defer the work
until extraction, where the benefit was small or absent.

Passed both bootstraps, 1,329 compiler and conformance cases, 82 SDK
and host cases, inspection, editor and compatible runtime checks.
All 538 diagnostics agreed and eight binaries changed. The three alias
probes included 1,152 return cases per level with forwarding, mutual
recursion, loops, early exits and cleanup. All matched on both engines.

## Share encoded function signatures in the linker

The runtime assembler already assigned duplicate signatures one index.
Use the same byte-keyed table for the application, including accessors,
callbacks and resumption. Lowering assigns the multi-value block indices
first. Compute the concrete record base once the distinct function types
are known. The recursive group still counts once in the section header.

Measured 121 alternating V8 compilations of each emitted module after
eight warmups with one module of each kind held live. These timings
include the engine's cache and exclude the SDK. On frozen input type
groups fell from 2,281 to 338 and the median from 0.818 to 0.671 ms.
On merged input groups fell from 3,153 to 370, section bytes from
24,632 to 9,040 and the median from 1.196 to 0.982 ms. Wasmtime ran
the whole merged compile in 700 vs 706 ms. The compiler made 11,724
additional constructions on that input. Packing short signatures in an
integer cut some temporary work but would duplicate the encoder and
need a fallback. The byte keys cover arbitrary arities.

The new assertion on equal and distinct float signatures failed at
both raw levels before the change. It passed afterward. Bootstrap
reproduced both runtime objects byte for byte. All 1,329 compiler and
conformance cases, 82 SDK and host cases and the inspection, editor,
shape, relocation and alias probes passed. As expected, the indices
changed all 84 comparison binaries. All 538 diagnostics agreed. For
alternating width changes compare each stage to its own fresh outputs.

## Read lengths and backing stores in the runtime helpers

The previous compiler passed all 32 frozen checks. Both memory peaks
were close to their limits at 567,184 and 786,304 KiB. Continue checking
both peaks in fresh processes.

* In separate trials, sharing positional labels or compressing relative
  source spans reduced some frozen peaks. On main the control reached
  561,008 KiB and candidates ranged from 555,360 to 687,360. No version
  improved both workloads consistently. A second per-module lookup table
  for short names removed about 23,000 allocations. Full builds took
  249.50 vs 249.80 ms and edits 2.42 vs 2.48 ms. Kept one index.
* Reusing an exclusive ring during growth removed 34,418 constructions
  and cut a V8 loop of 262,144 appends to a new record's single-element
  field from 4.10 to 2.83 ms. That required making backing storage
  mutable. In seven processes reading all seven packed representations
  took 2.18 vs 2.36 ms. Both frozen memory gates also failed. Keep
  the immutable backing reference and the new wrap and snapshot case.
* Tested returning a value and an invalid-index flag together. This
  maintained the panic at the original call site and nearly halved
  Wasmtime read times before post-link. The release compiler grew from
  3,219,945 to 3,289,308 bytes and V8 release writes took 7.77 ms against
  5.85 ms for the same seven lanes. Moving the panic into the helper
  instead cost about 30% on V8 reads. Dropped both.

The bounds helper now reads the ring's logical length in place. Emit
the casts as instructions within the existing array and text operations.
This leaves the check, error site, copy policy, field layouts and
evaluation order intact. The release compiler is 3,218,685 bytes.
On Wasmtime seven builds measured 679.46 vs 650.40 ms on main and
449.58 vs 430.66 ms frozen. Across 262,144 reads of each packed type
the ring change alone took 7.65 vs 5.17 ms on Wasmtime. A byte range
loop took 3.04 vs 2.28 ms on Wasmtime and 0.56 vs 0.55 ms on V8.

The added bounds assertion failed on the previous compiler. Bootstrap,
1,332 compiler and conformance tests, 82 SDK and host tests, diagnostic,
inspection, editor and mixed-runtime checks passed. All 84 compared
modules changed bytes with the runtime. They kept their public contracts.
Both engines also agreed on 3,780 combinations per level of growth,
wrapped queues, detaching fields and extending from the same array,
as well as 3,681 alias and ownership cases per level.

## Reuse the bounds of an exclusive array index range

After proving the standard cursor pattern, also check the projected
index binding. Require an exclusive i32 range from a nonnegative literal
to the length of an immutable parameter or single-assignment value, or
a field path from one. The item is the current index before advancement.
Use the existing traversal load and snapshot only when the receiver
and slot agree. Writes through places, computed indices and inclusive
ends still use checked reads. No new private runtime operations.

With 262,144 reads of a parameter, Wasmtime measured 0.74 vs 0.54 ms,
or 0.56 vs 0.48 after post-link. Reading two elements per iteration
took 1.52 vs 1.09 ms and 1.14 vs 0.96. V8 measured 0.26 vs 0.24
and 0.21 vs 0.18 on that pair. Main lost 9,351 bytes of linked code.
Full build times were close at 250.13 vs 251.22 ms in four short
alternating runs and 687.03 vs 687.13 ms on Wasmtime in seven builds.

The instrumented path test failed on the prior compiler. Both boxed
host inputs and native arrays passed. Checked the panic source for
inclusive ranges, negative starts, different arrays, mutation and an
offset index. Both engines matched in 2,860 comparisons at each level
including empty arrays, generics, saved elements, nested loops and
records. Bootstrap, 1,335 compiler and conformance tests, 82 SDK and
host tests, 538 diagnostic comparisons and the inspection, editor,
incremental link, shape and alias probes passed. Four of the 84 modules
changed code with all public contracts intact.

## Relocate optimized release metadata across source edits

An edit can change the ABI's source positions or the source map while
the Wasm instructions, data and names remain identical. Split only the
linker's known section order. Require equality of the bytes Binaryen
reads and the precise offsets and file identities it marks. Preserve
the order and grouping of every source location. Rebuild the output
map by moving those points while keeping unmapped segments intact.
An ambiguous position, changed code or unfamiliar encoding falls back
to the full optimizer. Always publish a new compiled module for changed
sections. Retain the existing single input and output per session.

On the same compiler and merged input, alternate the old and new SDKs.
Add spaces before the final operand of the comparison in `source.voyd`,
then insert a line before the Span declaration. In four rounds the
median end-to-end release times were 2,010.57 vs 216.89 ms and
2,017.50 vs 241.92 ms. An exact hit took 0.88 vs 0.82 ms. Changing
the executable comparison still ran the optimizer at 2,018 vs 2,040 ms.
Isolated map relocation on the compiler took 8–17 ms and an ABI-only
replacement about 0.1 ms.

All 556 individual releases matched a fresh Binaryen run byte for byte.
Of the pairs, 452 had different source metadata, 32 changed code and
32 were identical. Used instrumented and ordinary programs, comments,
CRLF, escaped paths, Unicode and column edits. The SDK fixture verifies
the fast path and both old and new panic locations across files. SDK
type checks, section and SDK tests and the self-host integration passed.

## Keep a local check when a fixed header's body moves

The revision comparison already verifies the complete header when a
compiler declaration starts at the same offset. Compare the old and
new syntax edits to the instructions at their respective positions.
Keep the stronger closed primitive requirement for direct calls. The
editor still requires its frame checks. This covers the non-primitive
byte views in the compiler's own string comparison.

Alternate the two compilers on the merged workload for nine rounds.
Adding spaces to the last comparison went from 192.36 to 5.93 ms.
Inserting a comment and newline there went from 188.33 to 5.95 ms.
Changing the operator after that took 191.36 vs 5.56 ms. The checker
visited one of 1,762 bodies instead of 1,638. Restoring the original
operator at fixed width took 2.19 vs 2.34 ms, with identical requests
at 0.53 ms on both. The same spacing edit on the frozen project took
117.26 vs 5.43 ms. In four release rounds on the merged project the
spacing edit took 210.48 vs 9.66 ms with the SDK map change in both
cases. The following comment took 205.50 vs 19.01 ms. All output
hashes matched.

Before the change the regression emitted all four functions. Now it
emits one. Added a separate differential run with byte loops, header
edits, changed offsets, Unicode, CRLF, error and repair, padded
operands, changed operators, nested calls and changed integer widths. Across
ordinary and instrumented builds at all three levels, 1,956 builds,
60 errors, 192 checks and 96 inspections matched cold results.
Bootstrap, compiler and conformance checks, hosts, editor comparisons
and the earlier span, call, fold and resize probes passed.

## Reuse optimized instructions across passive data edits

A literal can change the last Wasm data section without changing the
instructions that read it. The linked optimization passes never
evaluate these passive contents. Require identical bytes through code,
including the data count, and identical names. Confirm that the previous
optimizer output copied the data section verbatim. Only replace it with
the same number of nonempty passive segments with canonical integers.
Both sections follow the last instruction, so a longer string cannot
move a program counter. When the previous output omitted the map, check
that no mapped calls or leaf results have appeared. WAT still runs all
passes.

Change the compiler diagnostic “Unknown escape sequence” in the merged
lexer. Over four rounds post-link for “Missing escape sequence” went
from 1,798.60 to 0.21 ms and the subsequent Unicode message from
1,795.79 to 0.18 ms. The preceding compiler work still took about
220 ms. Reusing the existing string “Unknown” changed the code, so
the optimizer ran again at 1,790.74 vs 1,804.82 ms. All digests matched.

Compared 1,144 fresh and cached releases with repeated literals,
UTF-8, empty strings, CRLF, length boundaries through 65,897 bytes,
instrumentation, panic messages, mapped and unmapped output. There
were 774 changed hits, 50 exact repeats and 276 fallbacks after the
44 initial builds. Another 556 release comparisons, SDK type checks,
61 library, SDK and integration tests passed. The SDK regression runs
the old and new modules after an edit that must change instructions.

## Cache byte ranges for repeatedly read parameters

Count repeated reads of a Bytes parameter in direct bodies. One use
inside a loop also qualifies. Cache the array and range on entry to
each iteration of the self tail-call loop. Reject parameter writes,
including lane stores. Keep the original parameter available to
escaping loads and read each byte from the array at its point of use.

A scan of 262,144 bytes took 0.178 → 0.168 ms on V8 and 1.014 → 0.259
ms on Wasmtime before Binaryen. Paired reads took 0.291 → 0.286 and
1.700 → 0.362 ms. After Binaryen the V8 change was within 0.005 ms
on all five samples. The native scan and paired reads went from 0.567
to 0.255 and 0.883 to 0.376 ms. On the merged compiler workload median
full builds were 250.81 → 249.11 ms and 653.04 → 649.93 ms respectively.
Process peaks varied in both directions.

Rebuilt the compiler. All 1,335 compiler and conformance tests, 83 host,
SDK and integration tests, 538 diagnostic comparisons and 720 editor
requests passed. Eight of 84 binaries changed, all at the Voyd level.
Ran two additional 90-input suites at all three levels on both engines,
covering partial UTF-8 bytes, offset slices, mutually recursive calls,
captures and dictionary keys. The storage regression checks the emitted
view and exchanges arrays and ranges across a self tail call.

## Pass an immutable text span to byte readers

Prove a property of each direct callee on the lowered graph. Each Bytes
parameter must be used only for length, indexed reads, checked byte slices,
buffer extension or forwarding to the same kind of reader. Use reverse
reachability so an escape in any member of a forwarding cycle blocks the
whole chain. Reject suspension and uncertain argument positions. Leave
slice checks and the original evaluation order intact. Partial relinks
have no whole-program proof and keep the ordinary conversion. Their
isolated bodies must already have primitive signatures.

Full construction count on the merged input dropped from 5,907,309 to
5,868,739. Four rotated processes measured 249.09 → 249.81 ms on the
merged input and 160.26 → 162.36 ms frozen, with peaks moving in
opposite directions. Two sets of microbenchmarks gave similar results.
Here are the second medians for 262,144 iterations, in ms.

| Operation | V8 Voyd | V8 release | Wasmtime Voyd | Wasmtime release |
| --- | ---: | ---: | ---: | ---: |
| Forwarded byte read | 0.307 → 0.303 | 1.091 → 0.541 | 4.087 → 0.991 | 2.393 → 0.881 |
| Loop in reader | 0.367 → 0.359 | 0.953 → 0.749 | 3.119 → 1.560 | 1.810 → 1.053 |
| One-byte substring | 1.773 → 1.854 | 2.798 → 1.940 | 7.768 → 4.440 | 5.976 → 3.651 |
| Returned argument | 0.822 → 0.831 | 1.431 → 1.436 | 4.415 → 4.417 | 2.617 → 2.588 |

The storage fixture inspects the recursive reader and the dynamic
type returned through a mutually recursive pair. Bootstrap reproduced,
1,418 tests passed, 538 diagnostic comparisons matched and nine of
84 binaries changed. Repeated both 90-input suites for all levels
on both engines, plus the alias, append, return, editor and incremental
comparisons.

## Evaluate capacity hints without changing the seed

A disposable runtime and library added a checked ByteBuffer constructor
with initial capacity. Compared that pair against the same code with
reserve estimates at module, artifact, code, function and splice
construction sites. Estimated payload fell from 228.60 to 222.56 MB.
Over four processes the frozen median peak went from 575,144 to
585,192 KiB and main from 568,520 to 659,792 KiB. Full builds went
from 161.46 to 162.59 ms and 248.58 to 251.13 ms. Left out the change.
Using a new library API in the compiler would require promoting a
compatible seed. No seed files changed.

## Retention and projection alternatives

* A throwaway one-shot compiler kept transient syntax until an ordinary
  function consumed it. A later read could recover by reparsing the
  source. Storing the packed form in a Ref brought the frozen live heap
  at effects from 54.6 to 47.0 MB, main from 71.3 to 61.1 MB. Over five
  runs the peaks went from 484,368 to 568,400 KiB and 595,168 to
  616,304 KiB. Routing recovery through a callback, even with an explicit
  empty effect row, put that code on the continuation path. The merged
  build executed over 11 million constructors.
* Packing nearby spans and sharing positional labels alongside retirement
  helped the historical peak at a full build cost of about 4 ms. On main,
  three runs gave peaks of 567,632 vs 603,504 KiB. A second approach kept
  uncompressed expressions until consumption. A third saved each leaf as
  one node in the preorder archive. Both brought the historical peak
  below 500,000 KiB in three runs. Main rose from 554,800 to 752,992 and
  625,072 KiB respectively. Kept the current archive and no recovery path.
* Keeping field lenses of parameters in initially empty Wasm locals
  removed 51,615 constructions but increased estimated payload. Restricting
  that to loops removed 23,582 constructions. Both were within 1 ms of
  the 649 ms native build. Neither change justified a new set of locals
  and extra control flow at each projection.

## Retry short substring candidates directly

Scan for the first byte, then compare from the next byte. A mismatch
within four bytes takes constant time per candidate. On a later mismatch
use the existing failure links on the suffix starting one byte after
the candidate. This also preserves overlapping matches. A prototype
with one loop for both paths slowed a V8 miss from 3.26 to 3.89 ms.
An inner loop skipping impossible starts brought that back to 3.31 ms.

Medians for 262,144 searches with the reader proof already enabled.

| Needle and input | V8 Voyd (ms) | V8 release | Wasmtime Voyd | Wasmtime release |
| --- | ---: | ---: | ---: | ---: |
| g in abcdefgh | 1.878 → 1.366 | 1.935 → 1.482 | 4.424 → 3.170 | 3.637 → 2.898 |
| ab after repeated a | 9.141 → 4.679 | 8.273 → 4.880 | 21.866 → 7.691 | 18.480 → 7.247 |
| Four-byte Unicode match | 1.882 → 1.461 | 1.939 → 1.620 | 4.655 → 3.102 | 3.828 → 2.880 |
| Absent first byte | 3.261 → 3.312 | 3.418 → 3.444 | 7.322 → 7.083 | 6.607 → 6.571 |

A separate 1,024 searches with a 42-byte prefix were close before
Binaryen and took 0.769 vs 0.831 ms on V8 after. Merged full builds
were 249.83 vs 249.50 ms on V8, 649.02 vs 649.55 ms on Wasmtime.
No consistent peak improvement. Added a short overlapping search to
the existing library fixture. All 52 standard tests passed twice.
Checked 465,465 string pairs per level plus 9,594 mixed cases per
level with and without instrumentation against Node byte offsets.
The latter exercised all four combinations of sliced and owned inputs,
partial prefixes, embedded zeroes and repeated patterns through 8,192
bytes. Rebuilt from the seed and checked 1,418 additional tests, 538
diagnostic comparisons and all 84 modules. The new lines shifted the
editor's standard source positions as expected. With common library
bytes both compilers produced identical analyzers and all 720 editor
queries matched.

## Reuse unchanged groups of function signatures

Shifting spans still spent 35.7% of a sample in the host's metadata
reader. Tried streaming changed source positions directly in the compiler
without a temporary writer. Two rotations of 109 edits on the merged
workload went from 7.13 to 7.24 and 6.84 to 7.18 ms. Dropped that change.

In a reader session, split large compiler-ordered function maps into groups
at commas, checking each as a complete object. Reuse only an exact match
in the previous weak cache. Fall back for an own `__proto__` to preserve
JSON property semantics. No new cache lifetime or public wire change.
Expanded the host fixture for moving spans, frozen identities, unusual
keys and bad delimiters. All 83 host, SDK and self-host tests passed.
Compared 7,593 inputs to ordinary decoding, including 2,136 rejections.

Across 313 edits per case on the merged graph, median SDK time for
arithmetic, branch and conditional edits went from 5.066, 5.033 and
5.036 to 4.110, 4.063 and 4.034 ms. Their p95s went from 7.042,
6.735 and 7.071 to 6.182, 6.109 and 6.172. Identical metadata took
2.773 vs 2.787 ms. Decoding a single signature change among 1,486
went from 1.802 to 1.062 ms and among 8,916 from 9.854 to 3.748.
Changing all signatures and sites went from 4.718 to 3.887 ms but
p95 rose from 6.647 to 7.818.

A longer run with 545 distinct edits and periodic fresh comparisons
went from 4.842 to 3.978 ms (p95 10.623 to 8.965). Peak process memory
rose from 695,568 to 722,752 KiB in that run. Separate forced-collection
samples stayed flat near 75.7 and 75.2 MB respectively. The unchanged
compiler gate passed all 21 checks on its first round.

## Reuse a stable bound after promoting a counter

A second traversal of the pre-promotion tree added work for every
potential loop. Wait for the existing promotion pass to rewrite the
counter as a direct local. Check the immediately preceding initializer,
the strict comparison with the intrinsic length and the final increment.
Require a nonnegative i32 literal and a step of one. Reject other writes
to either the index or the root of the field path. A captured counter
cannot be promoted. Keep the snapshot decision made earlier.

* Seven process rotations, five loops of 1,048,576 elements on V8.
  Combined medians went from 4.282 to 4.106 ms and release from 3.971
  to 3.340 ms. The parameter and local array loops before post-link
  slowed from 0.606 to 0.697 and 0.624 to 0.689 ms. The field case
  went from 1.371 to 1.123. All five improved in release. All ten
  combinations on Wasmtime improved too. At 262,144 elements two
  reads per step took 1.612 vs 1.214 ms and 1.112 vs 0.982 in release.
* Three process pairs with the initial promoted version measured
  161.79 vs 161.01 ms on frozen input, 250.48 vs 250.00 on main,
  and 650.9 vs 651.6 on Wasmtime main. No reliable change to peak.
  The preceding full regression missed both process margins at
  575,408 and 793,440 KiB. All 30 other checks passed.
* Extended the collection test for the accepted field read and four
  rejected cases, including a call borrowing the index. The optimized
  access tests failed before the change. All 54 passed after. Rebuilt
  both stages and checked 1,418 tests, 538 diagnostics, 84 exact
  binaries, inspections, editor requests and fresh versus reused
  emission. Checked 2,860 range and counter cases per optimization
  level on each engine, including nested arrays and records.

## Pack positions in both persisted trees

Across four pairs of frozen V8 traces the peak occupied two ranges.
A major collection near the end of the fourth pair of builds left
about 57 MiB with no build active, or 98 MiB during compilation.
To identify the live allocations, instrumented GC construction sites
in a disposable compiler. Sampled about one in ten objects and all large
arrays into a finalization registry. At a chosen boundary collected twice,
aborted the run and counted the surviving samples. Treat these as rough
counts. The probe changes collection timing and finalization is best effort.
Arrival at effect checking included about 121,000 instructions, 121,000
array wrappers and 138,000 source spans on the frozen input.

The two archives share many of those spans. Compressing just one leaves
most objects reachable through the other. Store common positions in a
word relative to the original body. Keep the full span otherwise. Editors
use the existing trees. One-shot builds still share spans without the
cost of reconstructing them. In a separate process for each cell, after
five alternating edits and diagnostic collections, V8 heap usage in MB was

| Archive change | Frozen check | Frozen compile | Main check | Main compile |
| --- | ---: | ---: | ---: | ---: |
| None | 41.98 | 44.49 | 53.55 | 57.21 |
| Syntax only | 40.74 | 43.25 | 51.89 | 55.55 |
| Checked only | 41.57 | 44.08 | 52.94 | 56.60 |
| Both | 37.48 | 40.46 | 47.41 | 51.72 |

A dedicated mutable column object added 137,265 constructions when
compiling main. Packing even temporary syntax added 136,361. Passing a
mutable reference for exceptions alone cost about 7 ms on an initial
cached main check. Kept a shared encoder and decoder with local appends.
Over six measured rotations main checks rose from 188.81 to 193.50 ms
and emission after a check from 104.90 to 106.16. Three fresh pairs
on frozen input measured 160.46 vs 163.23 ms full, 1.99 vs 1.98 edit,
579,584 vs 496,304 KiB peak. Main gave 250.03 vs 256.36 ms full,
2.47 vs 2.65 edit and 776,336 vs 702,304 KiB. Earlier trials with
a reference for exceptions showed less than a 1 ms full build difference.

Expanded the existing 256-element check and relink fixture to cover a
span longer than 8,191 UTF-16 units. A further 60 generated builds
with Unicode, offsets up to 530,000 and both instrumentation modes
matched all fresh bytes and 120 inspections. Rebuilt and checked 1,418
tests, 538 diagnostics, 84 exact binaries, 311 inspections and 720
editor queries. All edit and relink stress comparisons passed.

## Verify the position archive against both gates

At `652b3eae` all 32 checks passed on the first round. Frozen builds
measured 162.22 ms full, 2.05 ms edit and 1,265.13 ms for post-link.
Peaks were 490,288 and 734,656 KiB. Repeated the 21 compiler checks in
three more processes. Peak pairs were 463,472 / 690,112, 496,544 /
742,928 and 491,040 / 732,960 KiB. Each passed independently.

Group the helpers with the other span operations. This keeps the
comparison in `before` at the end of the file as described by
`compiler-edit.mjs` when measuring the working tree too. It has no
effect on the three frozen inputs. Both bootstrap stages reproduced,
the construction count remained 5,869,662 and all the same checks
and incremental stress cases passed again.

## Check post-link inlining against both execution engines

Lowering the linked Binaryen limit from 22 to 18, 14 or 10 took the
merged input's post-link from 1,804 to 1,639, 1,521 or 1,000 ms.
The smallest file was 2,805,315 bytes against 3,206,913. Running the
resulting compiler on the same project produced identical bytes but
took 332, 343, 354 or 368 ms on V8 and 1,130, 1,138, 1,251 or 1,169
on Wasmtime. The bytecode interpreter on Wasmtime took 1.96, 2.06,
2.11 and 2.25 ms. The ray tracer there rose from 7.56 to 11.46 ms
at 10. Changing only the flexible limit to 10 did not change the
output. A smaller single-caller limit did little for time.

Checked individual exclusions under the original limits too.

- Keeping the general read helper out of line saved 133 ms but
  compiler execution rose from 340 to 358 ms on V8 and from 1,131
  to 1,156 on Wasmtime. Skipping the private scalar variants cost
  the ray tracer over 50% on V8 and more than doubled Wasmtime time.
- Keeping generated record snapshots separate saved 117 of 1,810 ms.
  A loop with a detached field then took 1.72 vs 1.44 ms on V8 and
  6.59 vs 6.04 on Wasmtime. Separate array wrapping, record writes,
  type tests and literal tests each saved at most 46 ms. The first
  two regressed field writes and element updates. A tag loop went
  from 0.79 to 0.99 ms on V8 when skipping type tests. Mismatched
  lengths and longer literal comparisons suffered with the last
  option. Keep the original inlining settings.

Revisited the second suspension analysis after cleanup lowering.
Two prototypes saved about 16,700 constructions, one by retaining
contiguous edge ranges and another by filtering out contributions
from changed bodies and callbacks. In a first comparison native builds
took 666, 664 and 668 ms. V8 gave 257, 258 and 254 ms and both
prototypes had higher median process peaks. Neither justifies another
invalidation path for closure order and retired arms.

## Read equal-width string alternatives once

A left-associated `or` can end with several tests of one local against
short literals of the same byte width. Run the prefix first, preserving
its control flow. When that fails, read the word once. The helper
returns -1 on a length mismatch. Even four-byte UTF-8 strings cannot
contain 0xff. Use two integer comparisons and an or for a pair, and
branch on each hit for longer sequences. Keep ordinary comparisons
for nonlocals, other lengths and runtimes without this helper.

An eager chain hurt first-choice hits on V8, up to 0.49 vs 0.26 ms.
Replacing the single-comparison helper too took the release cost of
an unequal length from 0.16 to 0.21 ms for three-byte literals. Leaving
it separate keeps its immediate false result. For a pair of tests the
extra branch added about 0.05 ms on unequal lengths. Use both results
directly there. The table covers 262,144 iterations in ms. Unless noted
the last choice matched half of the inputs and the other half missed.

| Test | V8 | V8 release | Wasmtime | Wasmtime release |
| --- | ---: | ---: | ---: | ---: |
| Two two-byte strings | 0.474 → 0.300 | 0.478 → 0.304 | 1.408 → 1.028 | 1.172 → 0.759 |
| Nine single bytes, first hit | 0.366 → 0.285 | 0.313 → 0.256 | 1.252 → 0.968 | 0.912 → 0.712 |
| Seven three-byte strings | 1.618 → 0.458 | 2.243 → 0.469 | 3.889 → 1.314 | 3.728 → 1.002 |
| Eight four-byte strings | 1.171 → 0.442 | 2.195 → 0.436 | 3.553 → 1.303 | 3.277 → 0.914 |
| The original mixed chain | 1.609 → 0.735 | 2.811 → 0.706 | 4.276 → 1.987 | 4.031 → 1.628 |

Main output grew by 356 bytes. Four process pairs took 252.21 vs
249.84 ms on main and 162.20 vs 163.16 frozen. Native main took
652.89 vs 649.56 ms. V8 peaks were 631,584 vs 580,608 KiB on main
and 491,576 vs 481,608 frozen. Treat this as an improvement to the
comparison itself. Other prototypes gave higher main peaks.

Extended the existing token relocation case for a different local,
a prefix with side effects, reversed operands, an embedded zero and
a multibyte string slice. Tested 8,262 combinations per level, per
engine and per pairing of both compilers with both runtime objects.
This included returns and exits in the prefix and input lengths up
to 31 tests. Rebuilt the independent stages and passed 1,418 tests,
538 diagnostic comparisons, inspection and editor parity and all
incremental stress comparisons. One of 84 comparison binaries changed.

## Reuse guest source buffers in synchronous analysis

The compiler host already keeps weak handles for one successful set of
uploads. Use that path for an exclusive editor request too. Keep the
return synchronous for the editor and commit asynchronous batches only
after fulfillment. Clear the active batch on exceptions or rejection.
A statistics read has no arguments and leaves the previous batch alone.
As for builds, each hit requires a full match on checked source contents.
Read failures, parse errors, restarts and reordered files were part of
680 paired SDK operations against the previous host.

Measured on the same analyzer with 1,100 leaves of 90 functions each.
After a full analysis, edit one leaf per event loop turn, rotating
through 51 equal-width replacements. Two process orders took 7.21 and
6.54 ms per edit before, 3.84 and 3.98 ms after (medians). With a stats
read after each request and collection every fourth edit in a separate
28-edit diagnostic run, 9.05 and 8.41 became 5.55 and 5.43 ms. Heap
after collection was 432 vs 428–430 MB. Changing widths in a smaller
graph took about 14.6 vs 13.1 ms. Field-heavy edits stayed near 54 ms.
The regular editor benchmark, including the server, took 19.89 ms
after an edit with a 2,736 MiB process peak. The retained session used
437 MB at 15 edits and 28 MB after close. No server code changed.

Added synchronous and rejected upload cases to the existing isolation
test and ran the host, SDK and bootstrap suites and inventory check.

## Spread wide integer keys over the table

Editor navigation deduplicates references within a file by packing
two UTF-16 offsets into one i64. Xoring the two words before hashing
makes equal pairs collide and related pairs cluster. Mix the upper
word before combining them for table placement. Leave public hashing,
custom witnesses, structural keys and floating-point handling intact.
Set and Dict traversal order is unspecified and can change for these
keys. Reuse the table probe for u32, i64 and u64 lookups with a guard
on the actual table type and a fallback for older runtime objects.

Insert each key once and test membership in the same set, in ms.

| Input | V8 | V8 release | Wasmtime | Wasmtime release |
| --- | ---: | ---: | ---: | ---: |
| 2,048 ranges (9i, 9i+3) | 4.458 → 0.104 | 4.554 → 0.121 | 10.065 → 0.172 | 7.638 → 0.154 |
| 2,048 pairs (i, i) | 19.148 → 0.078 | 22.195 → 0.097 | 53.232 → 0.164 | 38.999 → 0.146 |
| 65,536 nonpositive i64 | 3.155 → 2.588 | 3.635 → 3.124 | 8.456 → 5.229 | 7.367 → 4.676 |
| 65,536 consecutive u64 | 3.252 → 2.502 | 3.648 → 2.993 | 8.288 → 5.022 | 7.218 → 4.499 |

The new placement alone resolved clustering. Unboxed lookups kept
the win for ordinary sequences, especially in Wasmtime. Dropped a
separate wide comparison in generic probes. It added code to all
structural comparisons. The compiler benchmark grew 65 bytes before
post-link and 142 in release. Small programs without tables also
gained 6–8 bytes before post-link and none in release.

On the 99,001-function SDK graph, 17 timed edits after two warmups,
expanding the first body took 99.66 → 82.05 ms. Expanding the doc
comment took 101.70 → 85.64 ms. Adding a trailing blank line took
28.41 → 12.64 ms. Same-width edits stayed around 4.3 ms.

Extended the growth and deletion test. Passed both bootstrap stages,
1,418 tests, 538 diagnostic comparisons and the full editor and
incremental comparison runs. Ran 297 key checks per engine, level
and compiler/runtime pair, including both mixed pairs with and
without instrumentation. Aliases, generic reads, sign bits, growth,
copying, compaction and equality after reverse insertion all matched.

## Refresh callers of displaced positional functions

On a 99,001-function edit the checker could report 98,910 reused bodies
while still visiting every slot to reconstruct frames, effect rows and
dependencies. For an isolated function the positional parameters are
local, but its name can move under an unchanged call. Patch the local
observations, refresh the name and position in the matching effect row
and retarget callers from the original trace after all movements are
known. Filter by file before hashing a full target span. Fall back on
overlapping frames, different observation counts, mismatched rows,
named parameters, calls inside the moved body or failed proofs.

The editor also accepts moving a plain named parameter type whose
identity comes from its declaration. Type arguments, structural types,
changes to the declaration or unresolved inputs still take the full
path. Leave compiler movement checks intact. A parser restart sometimes
includes the preceding import. The workspace header check already
requires equality for every non-function, so exclude unchanged imports
and other unchanged declarations from the dirty set.

Median SDK ms on the same projects with only this change. In each case
edit one leaf per turn. Discard the first two edits and time 17 ordinary
or 13 field-heavy edits. The latter has 420 leaves of 50 functions
reading fields from an imported record.

| Edit | 99,001 functions | 21,001 with fields |
| --- | ---: | ---: |
| Same-width replacement | 4.27 → 4.12 | 58.42 → 2.10 |
| Expand first body | 82.05 → 23.57 | 168.64 → 11.12 |
| Expand leading documentation | 85.64 → 28.04 | 170.34 → 12.32 |
| Append blank line | 12.64 → 12.73 | 8.09 → 8.16 |

Excluding the unchanged import alone took the field-heavy same-width
case to 2.13 ms. Filtering calls by file saved about 3 ms in the wider
edits. A nested table of offsets had similar latency and added about
6 KiB to the guest.

Both new cache assertions failed on the prior guest. Passed bootstrap,
1,419 tests, 538 diagnostic comparisons, 84 byte comparisons, 311
inspections and 720 editor queries. Compared 2,565 edits moving
functions in the same file or across import edges and another 2,560
edits involving fields and parameter types against fresh analysis.
They included 994 requests with diagnostics, overlapping offsets,
aliases, cursor queries, changing readers and recovery after errors.

## Omit absent fields while building JS records

The host used to spread a template for all keys and delete any missing
optional. On V8 that can move a compact object into dictionary storage.
In a separate diagnostic experiment, simply spreading every inferred
effect row into a new object released about 49 MB after collection.

Instead, cache the required prefix, then append present fields in
declaration order. Define a property explicitly if the name shadows
an inherited property such as `__proto__`. This keeps the prototype,
field order and descriptor flags and avoids constructing a second copy.
Using a dictionary and copying again took 22.63 ms vs 11.09 ms to
project 32,768 seven-field values with an absent trailing optional.
Using the prefix took 7.22 ms. Mixed optional presence took 15.48 →
12.52 ms. A trailing optional always present took 7.78 → 8.23 ms.
Required fields remained near 6.5 ms.

On the same 99,001-body module, three runs alternating host order
took 1,074 / 1,001 / 975 vs 867 / 869 / 868 ms for initial analysis.
With a session and the last of 23 edits held, heap after collection
was 428 / 428 / 430 vs 383 / 380 / 380 MB. Edit medians stayed near
4 ms. The field-heavy session used 177 vs 167 MB. These are heap
diagnostics and exclude the process peak during full SDK builds.

Verified 13,608 record and union projections with overlapping property
names and all optional masks. Compared values, ordered keys, prototype
and descriptors. Added optional, inherited and trailing property cases
to the host boundary test. Passed type checking, 84 host, SDK and
bootstrap tests, inventory and 680 paired SDK operations.

## Compact the SDK's immutable analysis snapshot

Only declarations that can acquire children need an empty list of
their own. Share frozen empty parameters, nested declarations and
effect lists. Reuse the exact spans when the file, full declaration
and name token match an incoming function row. Advance in source
order and skip a mismatch. A map per file retained about the same
amount but needed a separate temporary index.

Copy retained row ranges into their final positions in one new array.
When the last complete snapshot had no effect additions, only incoming
rows can supply any. Publish the frozen combined list as-is when all
rows are inferred. Keep the normal split when a written row contributes
a diagnostic or a quick fix.

In three rotated pairs, a 99,001-function analysis after 25 edits
used 379 / 378 / 378 vs 358 / 357 / 357 MB of heap after collection.
The last result alone used about 94 vs 73 MB including process baseline.
Median equal-width edits stayed near 4 ms. Edits that changed a body
width took 15.26 → 14.30 ms, a doc change 17.72 → 17.22 ms and a
change in the last function of a file 14.47 → 13.58 ms.

Tested addition, repair and removal of a written effect annotation,
including frozen empty arrays and the original retained snapshot.
Passed the 110 SDK and language-server project tests. Compared 680
SDK operations and 5,100 generated projection revisions against the
previous implementation. The revisions covered full lists, unchanged
deltas, arbitrary retained ranges and 59,379 effect additions.

## Keep the parser's visible token at the cursor

On the merged compiler the parser read the current token 1.54 million
times, checked for the end 1.41 million times and tested line breaks
596 thousand times for 286 thousand tokens. Move the reads to advance
and rewind, including speculative type arguments and error recovery.
A diagnostic stops the cursor at its current position. Splitting
`>=` updates the visible token while retaining the input for lookahead
and a possible rewind. The editor uses the same initializer at nonzero
positions.

A parser-only harness read the 143 main files and counted all 5,235
declarations after each round. Caching just the line break and stop
position gave 35.43 vs 36.34 ms on V8 and 113.89 vs 116.40 ms on
Wasmtime. Recording a separate spelling flag or replacing 197 reads
with direct field access gave little additional benefit. The final
version took 32.82 vs 36.06 ms on V8 and 106.42 vs 116.71 ms on
Wasmtime. Five rotated full builds gave the following medians.

| Input | Previous ms | Current ms | Previous KiB | Current KiB |
| --- | ---: | ---: | ---: | ---: |
| V8 frozen | 161.90 | 158.78 | 489,728 | 496,912 |
| V8 main | 252.59 | 247.01 | 705,648 | 560,816 |
| Wasmtime main | 646.57 | 639.36 | | |

The main process peaks moved between roughly 550 and 777 thousand
KiB. The allocation count stayed constant and estimated volume
grew by 24,757 bytes. Treat this as a parsing improvement.

The existing arithmetic case checks adjacent type arguments, comparisons
and initializers. Compared 13,974 parses and 8,453 incremental editor
requests around those boundaries, incomplete blocks, markup, nesting
limits and truncated input. The latter included 8,126 requests with
diagnostics. Bootstrap, 1,420 tests, 538 diagnostics, 84 identical
binaries, 311 inspections and the separate 720 editor requests passed.

## Keep a weak reference to the last linked image during checks

Checking a project can queue several edits without emitting instructions.
Keep a weak reference to the private image after a successful check. The
guest determines whether it can apply the queued edits. A discarded
image, failed check, fresh instance or intervening checkout still works
with a full transfer. A release sharing the underlying bytes still
detaches on the first write.

Across 151 iterations on the merged compiler, medians in ms for the
whole check and build pair were as follows.

| Checked revision | Built revision | Before | After |
| --- | --- | ---: | ---: |
| Current | Current | 2.47 | 0.73 |
| Edited | Edited | 2.81 | 2.13 |
| Current | Edited | 2.82 | 2.05 |
| Edited then reverted | Edited | 3.44 | 2.68 |

A separate run at level none took 2.72 vs 0.87 ms on a hit, 3.17
vs 2.30 ms after editing. Unchanged release took 1.51 vs 0.95 ms.
An instruction change still took 1.79–1.83 seconds in release.

Extended the existing private byte transfer case across several checks,
a detached result and an undo. SDK and integration checks passed.
Compared 1,321 checks and 622 builds (16 failures, 100 concurrent
builds) with fresh results across all levels and instrumentation modes.
In a separate diagnostic, eight forced collections between check and
build all required a full transfer and eight immediate pairs used
deltas. Both reproduced the original and edited compiler hashes.

## Recheck the release path for instruction changes

Reversing the comparison in the compiler changed three bytes near the
end of a function. Inlining and local simplification changed both local
indices. Of 1,265 protected functions on that input, none retained a
byte-identical body. Directly copying changed instructions is unsafe.

Two experiments expanded 10,991 checked record reads before inlining.
Five rotated passes took 1,851 ms normally, 1,820 ms with a branch on
a successful cast and 1,813 ms with a branch on failure. Preparing and
pruning those expressions cost about 30 ms more. Running the resulting
compilers took 346, 352 and 342 ms on V8 and 1,138, 1,138 and 1,139 ms
on Wasmtime. Nested reads, field updates and loans showed only small
mixed changes. Left the existing optimizer intact.

## Verify the combined compiler and SDK

The [final report](README.md) uses producer `524f8720`. The merged
language server from `9dc08a8b` remained unchanged. A scan of tracked
Voyd sources found the retired conditional keyword only in its negative
syntax conformance test. The pinned seed and original gate budgets are
unchanged.

The [main project](main-after.json) measured 247.16 ms per full build
and 2.58 ms per edit. Median process peaks were 562,608 KiB before
post-link and 778,704 KiB including it. The [fixed historical project](frozen-after.json)
gave 159.23 ms, 1.98 ms and 496,304 / 734,528 KiB over three processes.
The full and compiler-only gates independently passed 32/32 and 21/21
on their first rounds. The [pre-merge input](after.json) saw smaller
peak reductions. The report includes all three comparisons.

Rebuilt the compiler from the seed and compared the SDK assets. Ran
the workspace checks, test inventory, full tests, acceptance budgets,
self-hosted tests and performance tests. Wasmtime reproduced the
compiler and ran the portable suite in both modes. Rust formatting,
Clippy, the renderer rebuild, native tests, mixed service, adapters,
installed distributions and Chrome checks passed. A distribution check
first caught a stale generated helper from an intermediate build.
Removed that output from the package directory, rebuilt and repeated
the check with the existing archive validation enabled.
