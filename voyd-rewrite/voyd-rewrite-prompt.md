# Implement the redesigned Voyd language end to end

You are the lead engineer for the Voyd rewrite. You have a fresh clone of `voyd-lang/voyd` at the tip of `main`. Work autonomously in this repository until I can write, compile, run, test and debug a real application in the redesigned language. I will write my own application and reference afterward. Optimize for the experience of doing that.

Build a fresh compiler core inside the existing product. You may make breaking changes to Voyd source, compiler internals and package boundaries where required. Preserve useful product functionality and existing consumers of the toolchain wherever practical. Finish with one production compiler used by the CLI, SDK, tests, browser playground and language tooling.

This is an implementation assignment. Start coding in this run. A plan, a passing subset, a parallel prototype or a demo driven by a special execution path is an intermediate result. Continue through integration, replacement of obsolete code, optimization and verification. You may use subagents.

## Read first

Read the entire reference, both test files and the implementation notes in `voyd-rewrite/`. Reopen the relevant sections as you work. These are the inputs I am giving you.

| Input | How to use it |
| --- | --- |
| `voyd-language-overview.md` | The design reference. Implement every described feature, including ones with weak test coverage. |
| `language.voyd` | My readable examples of intended behavior. Preserve the source and run it with the real Voyd test runner. |
| `language.test.ts` | Frozen Vitest acceptance suite. Read the adapter and fixture helpers too. |
| `voyd-implementation-notes.md` | Measurement contracts and additional integration obligations. Turn the host and runtime probes into runnable checks. |
| `legacy-cases.tsv` | Optional migration index to consult by subsystem. It maps 216 historical test cases to suggested actions. It has no authority over the new design. |

Read applicable `AGENTS.md` files and required pre-reads. At the audited revision these include `docs/agent-voyd-quick-reference.md`, `docs/testing/README.md` and `docs/testing/ownership.md`. Also inspect `docs/testing/conformance.md` and `docs/architecture/codegen-semantics-boundary.md`. The old quick reference, compiler, website and tests describe an earlier dialect. Follow repository engineering instructions while using the supplied design for language semantics.

Record the actual starting SHA and working tree status. The historical index was checked against `c3d72f9d1ad319cb680cb596e6d78c34aaa65b2f`. If main has advanced, inspect intervening changes and account for them. Keep the current checkout as the starting point. Work on a local rewrite branch, preserve unrelated changes and make coherent local checkpoints. Keep the starting revision accessible through Git. Leave publishing, pushing, deployment and merging to me.

## How to resolve uncertainty

My explicit design decisions in this brief and the reference govern semantics. The frozen examples specify concrete observations. Where the reference is silent, use the examples, then the implementation notes, then compatible behavior on main. When two sources genuinely conflict, preserve both originals, reduce the conflict to a minimal example and record the interpretation you chose. Adopt the smallest reversible rule consistent with the design, add an independent test and continue. Flag any resulting acceptance failure honestly. Give me a proposed correction separately. A missing feature or difficult implementation is never a specification conflict.

Keep the supplied inputs byte-for-byte intact. Record their hashes at the start and verify them at the end. The frozen files can contain mistakes. In particular, audit tests for accidental reliance on old syntax or ambiguous names before changing a language rule to satisfy them. You can move the intact test pair together into an appropriate permanent test location when integrating it. Keep a single canonical pair. Add separate tests for gaps. Never adjust a test, runner, diagnostic, optimization flag or counter to manufacture a green result. Avoid special cases for fixture text, filenames, host labels, input constants, function names or known output values.

Keep a short living record in `docs/rewrite/status.md` with the base SHA, current runnable commands, completed capabilities and evidence, provisional decisions, failures and next task. Update it at coherent milestones and before context handoffs. After a restart, read it and check the working tree before proceeding. Keep this lightweight.

## What to retain

**Use TypeScript, the existing npm workspace and Binaryen targeting WasmGC for this implementation.** Keep a clean backend boundary so a later compiler can replace the TypeScript implementation. Defer Rust, bootstrapping, a new build system and a second target.

| Area | Direction |
| --- | --- |
| `packages/compiler` | Build a fresh parser and semantic pipeline for the new grammar, types, access rules and effects. Replace lowering and code generation wherever they encode the old model. Salvage small, well-tested utilities selectively. |
| Compiler boundaries | Retain the purpose of `ProgramCodegenView`. Resolve types, calls, trait dispatch, effects and access before emission. Give codegen a coherent typed representation with source spans. Redesign its shape freely. Keep typing internals out of the backend. |
| `packages/lib`, `packages/js-host`, `packages/package-adapter` | Reuse compatible Binaryen helpers, host transport, scheduler, adapter loading and runtime infrastructure. Audit identity, continuation lifetime, cancellation and capability assumptions. Adapt or replace incompatible pieces. |
| `packages/sdk` and `apps/cli` | Preserve public entry points, useful command names, package loading, diagnostics, native test discovery and Node/browser integration. Route them through the new compiler. |
| `packages/std`, `packages/web`, `packages/vx-dom` | Port algorithms and APIs worth keeping. Rewrite Voyd sources for the new semantics. Keep the standard library in Voyd where practical. Reuse the renderer, protocol and codecs where their behavior fits. |
| Editor and site | Reuse the language server, VS Code client, playground and reference tooling around the new syntax and semantics. Preserve the useful UX. Update stale syntax, examples and documentation. |
| Tests | Retain portable observations, real integration boundaries, representative application fixtures, benchmarks and meaningful regressions. Replace tests of removed syntax, obsolete internal representations and old alias behavior with appropriate new expectations. |

Use the old implementation as a source of evidence. Read it when it answers a concrete question. Avoid dragging an entire dependency chain into the new core for one helper. Keep the old compiler runnable as a baseline during bring-up, using a separate worktree if useful. Never implement the redesign by translating into old Voyd, interpreting source in JavaScript, or falling back to the old compiler for unsupported features. Remove superseded production paths and migration scaffolding after the real consumers switch.

## Design decisions most likely to regress

- **Syntax.** Two-space indentation, expression blocks, parenthesized calls, aligned clauses, prefix and postfix match, trailing callbacks, short `=` bodies and explicit calls to returned functions. Keep HTML expressions in `.voyd`. Implement the built-in forms without a user macro expander.
- **Data.** `object` creates nominal data. `type` is transparent. `union` declares nominal object variants in a namespace and names their union. Union identity depends on the set of nominal alternatives, independent of order and alias name. Two declarations with identical-looking variants still introduce distinct objects. Support structural constraints, intersections, narrowing and exhaustive patterns. Remove nominal inheritance and a universal object fallback.
- **Values.** Assignment, field storage, ordinary arguments, returns, captures, iteration over ordinary collections and trait objects preserve value semantics. Physical sharing is allowed when invisible. `let` protects the value, `var` permits writes, `~` lends exclusive storage and `Ref` shares identity explicitly. Preserve exact writable storage types and restricted `-> ~self` chaining. Support user-defined subscripts and `with_pair`. Do not revive general borrow types, access attributes or implicit mutable captures.
- **Calls.** Preserve labels, defaults, evaluation order, generic inference and overloads. Dot lookup considers inherent methods, trait methods, then UFCS. Permission or effect failure after selection ends lookup. Expected results can fill generic arguments after selection. They cannot choose among overloads.
- **Traits and effects.** One trait declaration supports explicit values, dynamic dispatch and contextual instance operations. Distinguish `logger.Logger::write(...)` from `Logger::write(...)`. Support dependencies, coherent generic and blanket implementations, overloaded operations, selected and wildcard operation imports and scoped value copies under `with`.
- **Rows and continuations.** Infer ordinary functions, default trait requirements to the empty row and preserve callback polymorphism across exports. A concrete capability added by a package API must be declared. `tail` continues exactly once in final position on a normal path. `resume fn` permits zero or one continuation. Either can suspend. Preserve exclusive access over a wait only when independent access is impossible. Never suspend inside `Ref.update`. Exercise abandonment, cancellation and unwinding.
- **Errors and host access.** Keep absence, recoverable errors, panics and unhandled capabilities distinct. Preserve shape reification, typed codecs, explicit host grants and stable operation identity. Untrusted source gets no ambient I/O, raw intrinsic access or arbitrary compiler-time execution. Test denied operations. State the actual isolation limits.
- **Applications.** Use ordinary functions and closures for web registration. Prepare request decoding once at registration and account for per-request effects separately. The language owns HTML syntax. Libraries own element definitions, rendering and hydration.

The reference supplies the remaining rules. In particular, check number behavior, equality and key stability, optional chaining and propagation, visibility, module initialization, test declarations and runtime tasks. Treat floating-point key policy and physical Wasm memory exports as provisional where unspecified. Document and test the choices.

## Execute as a persistent engineering team

You own architecture, integration, quality and the final result. Use subagents where parallel work reduces elapsed time. Start with bounded read-only investigations of reusable runtime and Wasm components, test migration, and consumers that depend on compiler internals. Meanwhile, start the first executable path yourself. Keep each investigation tied to a decision and stop it when answered.

Agree on the smallest shared contracts before parallel writes. Give each worker a disjoint area, a real consumer and a test it must pass. Centralize changes to shared representations, workspace configuration and dependency versions. Integrate continuously. Avoid long-lived divergent implementations. Ask a fresh reviewer to derive adversarial examples from the reference independently of the implementation, then investigate and fix the findings. If delegation is unavailable, continue the same work yourself.

Use these milestones in dependency order. Reorder independent work when useful. Each milestone should leave a runnable program, meaningful tests and a working route to the next milestone. Continue without waiting for sign-off at each one.

1. **Establish the baseline.** Inspect package scripts and lockfile, install with `npm ci` and verify the existing compiler, public SDK, CLI and representative test lanes. Record baseline failures. Save the original suite and inventory through the base revision. Run the supplied fixture integrity checks. Identify all compiler consumers before replacing interfaces.
2. **Prove the full path early.** Compile a tiny file with a local, typed function and conditional into real WasmGC. Validate and execute it through the public SDK and CLI. Produce an accurate source diagnostic for an invalid sibling program. Attach the conformance adapter immediately. Build on this path throughout.
3. **Retire the largest risks early.** Before broad standard library porting, demonstrate an independently observed snapshot after mutation, a scoped mutable iterator implementation, a handler that suspends and resumes without replay, and an exported callback forwarder beside an export adding a capability. Implement the minimum supporting language machinery as needed. Verify ordinary calls remain cheap when handlers are absent.
4. **Complete the language.** Fill out the grammar, modules, name resolution, generics, structural and nominal data, union matching, constructors, closures, labels, overloads, traits, rows, handlers, exclusivity, errors and collections. Run focused examples in both build modes. Keep a feature-to-test checklist organized by reference section. Write focused tests for unrepresented behavior.
5. **Complete the runtime and products.** Port the standard library, tasks, typed host boundaries, SDK and CLI, native test discovery, language server, editor syntax, playground, package tooling, web and VX. Maintain source locations through lowering and optimization. Verify useful errors, hover, go-to-definition and completion on genuinely new syntax. Update maintained examples, docs and quick references. Preserve working public flows through the checkout and built distributions.
6. **Exercise an application outside the suite.** Build a small independent Voyd application that combines more than one module, typed routes, data decoding, a mutable dictionary with a retained snapshot, a substitutable trait-backed dependency, a recoverable error, and a typed HTML view. Run it with the real server on loopback. Exercise valid and invalid requests, inspect the response and OpenAPI, render and hydrate a view and verify an event. Automate the observations. Keep this example small enough for me to read. Do not use my private acceptance application.
7. **Measure, simplify and finish the cutover.** Verify counters, performance and behavior in optimized and unoptimized builds. Remove displaced compiler code, unused dependencies, duplicate implementations and obsolete compatibility branches. Use source control for history. Rebuild and re-run the real application, editor checks and acceptance suite after cleanup.

## Acceptance protocol

The supplied Vitest file can already switch compiler adapters. Use `tests/conformance/src/compiler-adapter.ts` as the starting contract and read the supplied test's local types. The adapter should invoke the same production compiler and host as the SDK. A bridge module exports `createConformanceCompilerAdapter()`. Use an absolute path in `VOYD_CONFORMANCE_ADAPTER` while bringing up the replacement. Wire the normal repository path to the new implementation by completion. Keep the existing adapter's responsibilities narrow. Preserve source spans, classify actual panics separately from raw Wasm traps and host errors, and record real ordered host calls.

Start at the repository root. The commands assume the original archive layout. If you move the pair, update the path in your commands.

```sh
npx vitest run voyd-rewrite/language.test.ts -t 'Fixture integrity'
VOYD_THROUGH=Basics npx vitest run voyd-rewrite/language.test.ts -t 'Debug.*Basics'
npx vitest run voyd-rewrite/language.test.ts -t 'Pairs'
```

`VOYD_THROUGH` selects a cumulative source prefix. Even Basics includes text, mutation and loops. Start with smaller independent smoke programs first. A shared compilation error can affect many tests. Fix the earliest real cause. The harness writes temporary source packages, so ensure standard library and `pkg::web` resolution works outside the repository tree too.

For acceptance, run the full suite with no prefix or name filter, then run the instrumented checks. If only the new bridge implements measurements, set `VOYD_CONFORMANCE_ADAPTER` to its absolute path for that run.

```sh
unset VOYD_THROUGH VOYD_MEASURE
npx vitest run voyd-rewrite/language.test.ts
VOYD_MEASURE=1 npx vitest run voyd-rewrite/language.test.ts -t 'Implementation budgets'
```

At handoff the files contain 86 native tests and collect 280 Vitest cases. Four fixture integrity tests only check the harness. Three budget tests are opt-in. The target is 277 passing in the normal run plus all three measured checks. Also verify the ordinary SDK-backed route with any temporary adapter override unset. Validate the actual native `test` runner on the unmodified Voyd file, including a deliberately failing assertion in a temporary copy with correct location and exit status. The Vitest-generated functions cannot establish native discovery.

Add an explicit reproducible repository command for the frozen suite, include its deterministic checks in CI and keep instrumented measurements in a named opt-in lane. The current conformance workspace targets `src`. The mere presence of a test file elsewhere does not put it in `npm test`. Make the working directory and adapter selection explicit. Keep versioned inputs and tests reproducible after a clean checkout. Avoid duplicate discovery.

### Preserve behavior without preserving bloat

Use the historical case index to decide what deserves a regression test. It records 142 suggested keeps, 37 changes, 36 retirements and one review, including optimized repeats. Inspect whole suites for mixed decisions. Translate retained observations into the redesigned syntax, reusing existing coverage where sufficient. Keep a concise mapping of significant changes and retired behavior to reasons or replacement checks. Inspect `docs/testing/test-inventory.json` for compiler-local tests with portable gaps. Give special attention to sibling field writes, module boundaries, generic wide returns, host identity, recursive shapes, callback forwarding and suspended loops. A legacy passing result is authoritative only where the behavior is intended to survive.

Preserve the repository's test ownership rules. Refresh the inventory when test files change and resolve review entries. Keep root tests meaningful through migration. Deleting failing assertions, broadly excluding old lanes or altering the frozen assets to make the build pass is unacceptable. Retiring tests of deliberately removed features is expected and should be auditable.

### Check the hard properties

Include independent cases for the last union clarification. Show that `type U = A | B` and `type V = B | A` are the same type even where exact storage is required. Show that a union declared with `union Shape` is interchangeable with an alias combining its qualified members. Reject exchanging objects from two separately declared families with identical payloads. Check exhaustiveness and generic specialization in each case.

Run every applicable probe in the implementation notes. Test cancellation, late completion, one-shot continuations, denied host capabilities, shared reentry, codec failures and cache invalidation through real boundaries. Show that independently compiled variants agree on results, diagnostics and ordered effects. Include release-mode assertions and overflow.

Implement `measure` with real compiler or runtime instrumentation. Validate counters with positive controls that would expose broken instrumentation. The million-call example alone cannot establish constant space. Count live frames including heap continuations, check dictionary replacement with and without a live snapshot, and report allocations and copied entries as well as whole-table copies. Compare equivalent workloads with the baseline where meaningful. Keep timing thresholds out of deterministic tests.

Before handoff, run `npm run check`, `npm test`, the full rewrite suite, the measured lane and clean build/distribution smoke tests. Verify affected-only commands actually include the rewritten packages. Confirm no production dependency on the legacy pipeline remains. Use the current repository guidance if scripts have moved.

## Communication and definition of done

Prefer brief updates after tangible results. Tell me what actually runs, what failed, any consequential choice and what comes next. Make ordinary engineering decisions yourself. If an external dependency is unavailable, pursue independent work, record exactly what is blocked and retry when there is a viable route. Never present skipped, simulated, unmeasured or compile-only results as executed behavior.

At the end, give me the exact commands to launch an application, run a single test, use the editor tooling and reproduce the full checks from a clean clone. Include the branch and base SHA, what was reused or removed, pass/fail/skip counts by lane, measured results, unresolved deviations and a short list of things worth trying in my own application. Keep the handoff focused on what I can verify. If a real blocker prevents completion, explicitly mark the result incomplete and leave a precise resumption point.

Begin now.
