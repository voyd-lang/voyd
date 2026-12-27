# Editor analysis in Voyd

On the largest project the median dependency edit fell from 457 ms to 33 ms.
The tradeoff was a slower first check and more retained heap. The server now
uses the [same front end](../../../../packages/compiler/selfhost/README.md#editor-analysis)
as the SDK. It can reuse checked bodies and unchanged source outlines across
edits. It also keeps the guest's last checked graph alongside JavaScript
editor data.

## What moved

The inventory at `e5bca588` found ten modules in the language server importing
`@voyd-lang/compiler/analysis.js` directly. The [SDK migration guide](../../../../packages/sdk/README.md#migrating-tools)
lists the public changes.

| Previous consumer | Current source of information |
| --- | --- |
| Project, workspace and service | One synchronous analysis session per workspace, the SDK resolver and the analyzer's bundled sources |
| Completion context and imports | Synchronous parser, diagnostic recovery and checked trial imports |
| Declarations, completion and markup | Source outlines, scopes, occurrences, selection-specific members and element metadata |
| Navigation and outline | Immutable names, ranges, signatures and type declarations, indexed by file on demand |
| Node and browser SDKs, compiler helpers, documentation, bindings and CLI inspection | Voyd compiler and explicit public contracts. The SDK owns source and diagnostic types. |
| Benchmark controls and stage snapshots | Verified pinned Voyd compiler and matching runtime objects, separate from the current SDK |

The remaining TypeScript references at this stage were internal compiler tests,
source bundling, release and inventory tooling, historical profiler probes and
documentation. No installed application depends on that workspace. The previous
implementation was retained for the comparison before retirement.

## Editor measurements

[Raw measurements](measurements.json) used Node 26.15.1 on macOS arm64,
Apple M5 Ultra. The TypeScript run used the server at `e5bca588`. The Voyd
run used the analyzer identified in the JSON file. Each row uses a new process
and [one entry with generated leaf modules](../../../../tests/performance/scripts/editor-project.mjs).
The first column counts all functions, including the entry. Times are
milliseconds. First check is one observation after module loading. The other
columns are medians of five edits to different leaves. Each edit changes a
body and the documentation shown at its call site. A fresh project must
agree on diagnostics and hover, including the new revision number.

| Functions | Server | First check | Fresh | After edit | Hover | Fresh / edit |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 501 | TypeScript | 51.66 | 27.33 | 15.69 | 0.92 | 1.74× |
| 501 | Voyd | 87.18 | 47.88 | 10.41 | 0.11 | 4.60× |
| 42,501 | TypeScript | 401.52 | 346.77 | 170.78 | 2.90 | 2.03× |
| 42,501 | Voyd | 703.96 | 593.70 | 15.48 | 0.20 | 38.36× |
| 99,001 | TypeScript | 864.13 | 824.70 | 456.94 | 6.79 | 1.80× |
| 99,001 | Voyd | 1545.07 | 1471.65 | 32.85 | 0.23 | 44.79× |

The [retained run](../../../../tests/performance/scripts/language-server.mjs)
used one workspace, verified hover on every edit and collected garbage twice
before each sample. Columns below give V8 heap used in MiB. The last column
shows resident process memory after edit 15. RSS includes engine code,
allocator reserves and native data. Closing all documents releases the
project but need not immediately return reserved pages to the OS.

| Functions | Server | Before | First | Edit 5 | Edit 10 | Edit 15 | Closed | RSS at 15 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 501 | TypeScript | 13.4 | 23.2 | 23.5 | 23.6 | 23.7 | 15.3 | 196.8 |
| 501 | Voyd | 13.1 | 24.4 | 24.6 | 25.1 | 24.8 | 15.6 | 188.2 |
| 42,501 | TypeScript | 15.0 | 96.9 | 97.2 | 97.4 | 95.8 | 15.3 | 550.7 |
| 42,501 | Voyd | 14.7 | 193.2 | 193.4 | 193.7 | 193.9 | 20.9 | 493.8 |
| 99,001 | TypeScript | 17.4 | 202.4 | 202.6 | 202.8 | 201.3 | 17.7 | 1057.1 |
| 99,001 | Voyd | 17.0 | 440.1 | 440.4 | 440.8 | 441.0 | 35.3 | 941.1 |

These synthetic leaves mostly contain tiny, independent functions with
explicit signatures. The speedups do not estimate the cost of large changes
to public interfaces or generic declarations. Sharing immutable empty
flow and binding tables saved about 99 MiB on the largest project compared
with an earlier Voyd analyzer build. A smaller declaration representation
shared between the signature queue and editor would be worth measuring.

To repeat both runs, use the [editor commands](../../../../docs/editor.md#opt-in-latency-benchmark).
For the small project set the leaf count to 500 and functions per leaf to 1.
Run the retained command with the same dimensions separately.

## Correctness and distribution

- Compared the original 36 project fixtures before and after migration.
  All 150 returned values matched after normalizing the temporary project
  directory. They covered 64 diagnostic lists, 46 completions, 11 hovers,
  15 definition or type lookups, four reference lists, eight rename or
  prepare-rename results, one outline and one quick fix.
- Replayed 1,719 revisions of the 205 conformance entries through each of
  the virtual and disk-backed loaders. Changes included literal edits,
  operator and method changes, a non-BMP prefix with CRLF, added declarations,
  ill-typed bodies and repairs. Every incremental editor snapshot matched
  a fresh query. Diagnostics matched the compiler check for the same inputs.
- Compared the pre-migration and current Voyd stages on 410 builds. All
  62 successful builds agreed byte-for-byte. Ten error cases changed
  type-mismatch wording and one changed unknown-name wording to match the
  editor. The unselected-test declaration now identifies its quoted title
  instead of the keyword. All other diagnostics, declarations, inspections,
  costs and host contracts agreed. Eighteen additional Unicode builds at
  three optimization levels preserved source maps, UTF-16 columns, ABI
  sections and complete Wasm.
- Tested packaged CLI commands, the installed language server, strict
  TypeScript consumers and browser imports from isolated tarballs without
  the old compiler. Chromium rebuilt the packaged compiler and ran the
  analyzer and playground. The installed VSIX passed both Restricted Mode
  and trusted-workspace checks in VS Code 1.88.0.
- The separate [frozen regression benchmark](../selfhost-regression/README.md)
  passed 30 of 32 comparisons. Full build and edit medians were 224.07 ms
  and 7.59 ms. Peak RSS of the compiler benchmark exceeded both limits,
  at 837,152 KiB before post-link and 1,021,040 KiB through release builds.
  Its original baseline was 525,856 and 731,744 KiB respectively. This
  process includes fresh compiler builds, a warm SDK and the optimizer.
