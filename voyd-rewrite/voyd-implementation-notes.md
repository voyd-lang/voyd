# Voyd implementation and verification notes

The reference describes what a program means. The two test files check observable behavior. This page describes how to run them and what else to measure before relying on a compiler build.

## Start with the examples

Keep `language.voyd` beside `language.test.ts`. From the Voyd repository root, use the relative path to your copy in these commands. The commands below assume both files are in the current directory.

```sh
npx vitest run language.test.ts -t 'Fixture integrity'
VOYD_THROUGH=Basics npx vitest run language.test.ts -t 'Debug.*Basics'
npx vitest run language.test.ts -t 'Pairs'
npx vitest run language.test.ts
```

The first command needs only Vitest and Node. It checks the examples and fixture layout. The others need a compiler. Use a Node version that supports the emitted WebAssembly features and the project's Vitest version.

For a new compiler, set `VOYD_CONFORMANCE_ADAPTER` to the path of a module exporting `createConformanceCompilerAdapter()`. Without it the suite loads `tests/conformance/src/load-compiler-adapter.ts` from the repository root. Run from a checkout with the relevant standard library and dependencies available. The web fixture needs `pkg::web` resolvable from a temporary source tree.

Use `VOYD_THROUGH` during bring-up. Its value is the exact text after a `// MARK: ` comment. It ends the runtime file at the end of that chapter. Combine it with Vitest's `-t` filter. Unrelated TypeScript cases and the whole-file syntax check remain available. Unset it for a full run.

### Adding a case

- **Successful Voyd behavior.** Add a named top-level `test "Topic / observation":` with at least one assertion in its indented body. Use unique names and keep each test independent. Put helpers next to their tests. A helper name must be unique in the file unless it is an intentional overload.
- **Separate compilation.** Add `check` for a program that returns a known integer. Use `accepts` only for compile-time requirements. A file map describes a package without creating permanent fixture directories.
- **Diagnostics.** Call `reject` with a reason pattern and put `// error` on the offending line. Match the cause of failure. Avoid generic patterns like “error.” For a compound declaration, move the marker if the agreed diagnostic points to a more useful token. The checks use source offsets in the same units as JavaScript string slices.
- **Runtime failure.** Use `panicCase` for a Voyd panic. A host exception, unknown Wasm trap, compiler crash or timeout fails the test. Adapters must distinguish a real Voyd panic from a generic trap. Keep the panic message and source information.

### What is actually executed

The runner sends the original test file with a tiny entry point to the compiler as one syntax check. For runtime checks it replaces each one-line test header with a distinct exported function, preserves the body and appends a success sentinel. It compiles this program once per mode and invokes each entry separately. Assertions must run in optimized builds too. A worker that compiles the same file twice must honor the requested optimization flag.

The generated entries let the existing adapter run ordinary assertions. The native test runner also needs a separate integration check. Discover the unmodified file, compare the discovered names against the source, run each once, then deliberately fail one assertion in a temporary copy. Verify the title, location and nonzero exit status. Compilation alone cannot prove discovery.

The TypeScript suite also compiles isolated programs. A failure in one isolated program does not invalidate the others. If many generated entries fail with one compile diagnostic, fix that first. Use `VOYD_THROUGH` to shorten the input while investigating.

## Proposed performance gates

These are initial implementation targets. They do not constrain object layout, collector, calling convention or optimizer passes. Review the budgets against the first working backend.

### Tail recursion

The ordinary suite supplies a depth of one million through a host operation. A successful answer and exactly one host request establish that the workload completes correctly. A large stack could also pass.

For the stronger check, count the maximum number of simultaneously live Voyd frames, including frames represented by heap continuations. Count a reused tail frame once. Measure a depth of 1,024 and a depth of 1,000,000. Allow at most one additional live frame. A loop transformation, a Wasm tail call and a bounded trampoline can all meet this goal.

Cross-check the counter with an unoptimized, deliberately non-tail-recursive control at a safe depth. Confirm the counter increases. Inspect the generated Wasm when a counter changes unexpectedly. Looking for one specific opcode would exclude valid implementations.

### Dictionary updates

The measurement program builds a 128-key dictionary. It repeatedly replaces two existing keys with chained `set` calls, first 128 times and then 8,192 times. The final checksum depends on both updated keys and the earlier value.

| Workload | Initial budget |
| --- | --- |
| Unique writable dictionary | Zero full-table copies |
| One snapshot read after the writes | At most one full-table copy |
| Either workload as the replacement count increases | No additional full-table copies |

Count a full duplication of live entries, including equivalent bulk copies under other names. Count capacity growth separately. A persistent implementation might satisfy this budget and still allocate heavily. Also report allocated bytes, copied entries, growth events and peak live bytes per workload. Compare against a simple loop of individual `set` calls on the same keys.

Use a positive control with two independently modified, subsequently observed snapshots to verify copy counters on a copying backend. Track allocations on a persistent backend even when full copies stay at zero. Keep wall-clock measurements separate from conformance and compare repeated warm runs on the same machine.

### Running the counters

```sh
VOYD_MEASURE=1 npx vitest run language.test.ts -t 'Implementation budgets'
```

This opt-in group expects a `measure` method on the compiler adapter. The method compiles the supplied source with optimization, calls `probe` with the supplied integer arguments in a fresh instance and returns actual observations.

```ts
type Request = {
  source: string
  entryName: "probe"
  args: number[]
  optimize: true
}

type Observation = {
  value: number
  peakLiveFrames: number
  fullTableCopies: number
}
```

Record counters for the entire call, excluding compilation and host setup. An unavailable counter must fail the measurement run. Never substitute a zero for missing instrumentation. Keep the normal compile and run path independently tested.

## Checks requiring a real runtime or host

The following are integration acceptance criteria. The two files exercise the relevant syntax and parts of these behaviors. The remaining observations require runtime hooks, a scheduler, or a real host. Treat each row as open until its observations have been collected.

| Area | Probe and expected observation |
| --- | --- |
| Suspension under exclusive access | Pause a database read inside a call holding a local `~` argument. Test both continuation modes. A resumed call writes once. Abandonment or cancellation releases the access. An independent attempt to reach that storage while held must fail. |
| Shared storage | Try a locally handled operation that genuinely suspends inside `Ref.update`. The update must never stay active across a scheduler turn. An empty row alone is insufficient. Check rejection or a runtime guard according to what the compiler can prove. Exercise a panic during an update and confirm later access succeeds after unwinding. |
| Task ownership | Run a successful child, an observed failure, an unobserved failure and a detached failure. Only the unobserved attached failure fails its owner. Cancel the owner, then deliver a late host completion. Verify one cancellation outcome, no callback replay and no retained continuation. |
| Clock and scheduling | Advance a fake clock to just before and then exactly at a sleep deadline. A sibling can run while the sleeper waits. Count the one wakeup and verify that sleeping created no child task. |
| Handler identity | Use same-named operations in two modules and two overloads of one operation. Give them distinct IDs and different answers. Compare operation IDs, typed arguments, order, results and source locations across debug and release. Exercise host termination without resume. |
| Host boundaries | Run a typed argument and result round trip with a nested record, a named union, bytes and a 64-bit integer. Supply malformed input. Check rejection before the body runs. Confirm a missing capability or external adapter blocks access and that separate runs cannot share handles. |
| Data | Reify a recursive generic type at two specializations in one graph. Resolve each reference by graph-local key. Check docs, field order, optionality and distinct keys. Verify duplicate fields, bad variants and a bad nested field report the right category and rooted path. Confirm custom representations agree across codecs and the host. |
| Web | Register `/api/users/:id` once and count decoder preparations. Send numeric IDs with absent, true and malformed Boolean query values. Expect one preparation, correct typed values, and no callback for malformed input. A path mismatch fails registration. Check the same fields in OpenAPI and verify per-request capabilities separately. |
| VX | Render the reference's controls on the server. Hydrate in a browser. Click once and require exactly one typed message. Check disabled state, escaping and DOM updates. Compile a different element library against the same file syntax. |
| Compiler caches | Compare cold builds, warm builds and a build following a dependency edit. Change a public row, a private body and a public field separately. Require identical diagnostics and runtime results to a clean rebuild of each revision. |

## Remaining decisions

Keep floating-point key behavior for NaN and signed zero open until the equality and hashing contract is settled. The physical Wasm memory export policy is also open. The suite checks for a callable entry point without prescribing the rest of the host ABI.


