# Portable coverage after the rewrite

The pre-rewrite compiler, test inventory and 216 manifest cases are available at `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f`. The [historical index](../../voyd-rewrite/legacy-cases.tsv) records 142 keeps, 37 changes, 36 retirements and one ABI review, including optimized repetitions. The redesign determines the expected behavior. The map below groups equivalent observations across those cases.

The two canonical inputs are the [native examples](../../voyd-rewrite/language.voyd) and their [frozen harness](../../voyd-rewrite/language.test.ts). The [portable manifest](../../tests/conformance/manifest.json) adds independent programs. Each program compiles once per mode and shares its artifact across entrypoints. Both modes must return the same expected values, panic categories and ordered host calls. Diagnostics must agree between modes and point at the named source fragment. Invalid programs are separate so an earlier error cannot hide a later failure.

The [native engine lane](../../scripts/portable/run.py) reuses the executable manifest cases and the original Voyd test declarations in Wasmtime. Storage internals now belong to the [Wasm backend tests](../../packages/compiler/src/codegen/__tests__/storage.test.ts). Wire bytes and malformed inputs cross the [SDK data boundary](../../tests/integration/src/data.test.ts). The [JS host tests](../../packages/js-host/src/data/__tests__/boundary.test.ts) retain JS-specific transport checks.

## What replaced the original assertions

| Previous group | Cases | Current observations |
| --- | ---: | --- |
| Syntax | 4 | Frozen Basics and HTML cover interpolation, escapes, attributes and typed events. `syntax.unclosed-element` and `syntax.individual-labels` check malformed inputs. |
| Typing | 12 | Frozen Syntax, Function calls and Write access own label, overlap and capture rules. `typing.initializer` checks precise UTF-16 offsets. `typing.non-callable`, `typing.immutable-binding`, `runtime.iteration` and `runtime.storage.independent-callback` exercise the remaining boundaries. Objects can now share a union regardless of representation. |
| Borrowing in both modes | 76 | Frozen Values, Mutation, Ref and Pairs cover ordinary copies, exclusive access, scoped updates and disjoint keys. `runtime.storage` adds sibling writes through forwarded projections, labeled replacement, mutable trait storage, and a change of implementation. `typing.overlapping-projections` and `typing.writable-subscript` cover invalid access. |
| Scalar operators and ranges | 12 | Frozen Basics, Operators and Ranges cover negation, bound evaluation and endpoints. `runtime.iteration` covers retained iterator values and both signed limits. `effects.suspension.nested-loops` observes skipped and completed iterations. |
| Wide returns and value types | 45 | `runtime.wide-values` checks every field after generic, tuple, trait, closure and continuation boundaries. Retained array elements, optional payloads and old owners survive replacement and growth. Frozen Data, Optionals and Traits own their shared language rules. |
| Trait dispatch, intersections and calls | 14 | `runtime.calls` covers transitive aliases, labeled callbacks, argument containers and tuple implementations. `runtime.storage.constrained-writes` keeps precise storage. `traits.witness` distinguishes replacement, variant and union dispatch. `typing.intersection-access` rejects writable widening. Frozen Calls and Handlers use one argument list per invocation. |
| Core language | 12 | Frozen Control, Closures, Operators, Patterns and Dispatch cover aligned clauses, explicit receivers and recursive unions. `runtime.unions` and `typing.*exhaustiveness` check exact alias equivalence, generic specialization, missing members and distinct families. Structural payloads live inside nominal variants. |
| Collections and fixed arrays | 11 | Frozen Arrays, Pairs and Dictionary cover bounds, slices and entry snapshots. `runtime.iteration` covers retained shared elements and overlapping fixed copies. `runtime.keys` covers the provisional floating key policy, generic keys and custom equality under collisions. |
| Optimization and traps | 5 | Frozen Panics and Defaults cover assertions, integer division, omitted parameters and failed writes. `runtime.arithmetic` checks signed limits, intentional wrapping and representable neighbors. `runtime.calls` and `runtime.wide-values` retain the evaluation-order checks. |
| Effects | 11 | Frozen Inference, Rows, Modules and Handlers cover inference and exports. `effects.handlers`, `effects.scoped-control`, `effects.suspension` and `modules.forwarding` exercise the whole answer of a resumed computation, independent generic receivers, callback forwarding, termination and ordered requests. Additional invalid clauses check path-sensitive tail use and overload selection. |
| Modules | 13 | Frozen Modules and More than one module cover declaration cycles, imports, nested roots and visibility. `modules.packages` exercises generic re-exports, an imported operator and one-time initialization. Independent cases reject initialization cycles, hidden methods, bypass of package roots and omitted prelude names. |
| Wasm | 1 | `wasm.entry` requires callable public functions, no default linear memory export and no implicit WASI imports. The host transport remains an implementation choice. |

The 36 retirements comprise 32 repeated public borrow or persistent mutable-alias cases, two typing contracts for borrowing and result attributes, and two user-macro expansions. The language uses `var`, `~` parameters, method-only `-> ~self` chaining, explicit `Ref` identity and fixed compiler forms. `syntax.mutable-alias`, `syntax.inheritance` and `typing.unknown-object` prevent the displaced rules from being reintroduced. The original layout restrictions, instruction names, macro expander diagnostics and synthetic typing tables have no new portable contract.

## Inventory and verification

The base inventory identified 57 uncovered and 25 partially covered compiler-local files. Its portable gaps guided the source cases above, particularly generic wide results, callback forwarding, nested loops, tuple projection, hidden fields, nominal union identity, initialization and source spans. Host IDs, codec graphs, cancellation, cache invalidation, web registration, browser hydration and distribution behavior need separate integration checks. The portable adapter cannot establish scheduler lifetime or browser behavior.

Run from the repository root.

```sh
npm run --workspace @voyd-lang/conformance-tests test
npx vitest run tests/conformance/src/conformance.test.ts -t 'runtime.unions'
npx vitest run voyd-rewrite/language.test.ts
```

The manifest and the frozen pair have separate entrypoints. See the [coverage checklist](checklist.md) for individual case IDs and the [rewrite status](status.md) for execution evidence and remaining failures.
