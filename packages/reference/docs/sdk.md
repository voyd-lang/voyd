# Using the SDK

The SDK compiles Voyd source and invokes an exported function by name. In a
browser, use `@voyd-lang/sdk/browser` and run the compiler in a module worker
so large programs keep the interface responsive.

```typescript
import { createSdk } from "@voyd-lang/sdk";

const sdk = createSdk({ compilerCache: "memory" });
const program = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (program.success) {
  console.log(await program.run({ entryName: "double", args: [21] }));
} else {
  for (const { message, span } of program.diagnostics) {
    console.error(span.file, span.start, message);
  }
}
```

## Debugging

Diagnostic spans use JavaScript string offsets. Use
`source.slice(span.start, span.end)` on the indicated file to inspect a
reported expression. For an optimized build set `optimize: true` in the
compile request. Set `emitWasmText: true` to inspect `program.wasmText`.

## Host access

Pass handlers for the operations you grant with each run. Keep grants as
narrow as possible. A program may still compute indefinitely or allocate
memory. Limit resource use separately, for example by terminating a worker
when a user stops a run.

```typescript
const clock = await sdk.compile({
  source: `
pub trait Clock
  fn now(self) -> i64

pub fn main(): Clock -> i64
  Clock::now()`,
});

if (clock.success) {
  const instant = await clock.run({
    entryName: "main",
    handlersByLabelSuffix: {
      "Clock::now": (control) => control.resume(42n),
    },
  });
  console.log(instant);
}
```

A name suffix must identify exactly one operation. Prefer stable operation
identifiers in deployed integrations. Host-side JavaScript is trusted code.
Only install adapters you trust.
