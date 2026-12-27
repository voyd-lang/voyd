# Integer encoding trial

Run `node scripts/selfhost/encoders.mjs` after `npm run build` and `npm run bootstrap:selfhost`. The [driver](../../../../scripts/selfhost/encoders.mjs) replaces only the three encoder bodies in independent, in-memory compiler and runtime sources. It checks that the trial compiler reaches a fixed point, compiles the original sources back to the original Wasm bytes and regenerates the normal and instrumented runtime objects byte for byte.

The byte oracle uses JavaScript BigInt arithmetic and `Buffer.writeUInt32LE`. It covers the values immediately below, at and above powers of two in the original domains. The signed encoder takes an i64, including its minimum and maximum. The unsigned index and fixed-width metadata encoders take nonnegative i32 values. The [V-517 run](unsigned.json) checked 374 signed and 91 nonnegative inputs per version. The compiler grew from 1,760,707 to 1,761,349 bytes in this isolated trial.

| Implementation | Probe bytes | V8 median, µs | Wasmtime median, µs |
| --- | ---: | ---: | ---: |
| Division and remainder | 16,092 | 162.38 | 303.71 |
| Masks and shifts | 16,832 | 118.17 | 289.21 |

The fixed workload writes a signed LEB128, an unsigned LEB128 and a word for each of 4,096 indices. The table reports direct calls to the same optimized Voyd Wasm on an Apple M5 Ultra, Node 26.15.1 and Wasmtime 51.0.0. Each median uses 101 checked calls after 100 warmups. The sizes include the full probe module, including its export wrappers and metadata. These measurements apply to the encoding loop. Compiler latency is tracked independently by [the regression benchmark](../selfhost-regression/README.md).
