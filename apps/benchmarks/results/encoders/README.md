# Wasm byte encoders

Run `node scripts/selfhost/encoders.mjs` after the SDK build and `npm run bootstrap:selfhost`. The [driver](../../../../scripts/selfhost/encoders.mjs) compares the current [binary writers](../../../../packages/compiler/selfhost/src/binary.voyd) with the three division-based functions from `e4709629` in memory. The older writers must reach a fixed point, reproduce the current compiler and regenerate both the normal and instrumented runtime objects byte for byte.

## Backend migration (V-527)

The [recorded run](backend.json) checks canonical signed i64 LEB128 and nonnegative i32 indices and metadata words. It covers values immediately below, at and above each power of two within those domains. Both versions matched an independent BigInt and `Buffer.writeUInt32LE` oracle for 374 signed and 91 nonnegative values. The complete 4,096-item output matched as well.

Each item writes an unsigned LEB128, a signed LEB128 and a four-byte little-endian word. These are medians of 101 direct calls after 100 warmups, in microseconds on Apple M5 Ultra, Node 26.15.1 and Wasmtime 51.0.0. Probe bytes include the full optimized Voyd module, its export wrappers and its metadata.

| Implementation | Probe bytes | V8 µs | Wasmtime µs |
| --- | ---: | ---: | ---: |
| Division and remainder | 16,496 | 145.54 | 361.54 |
| Masks and shifts | 16,127 | 120.21 | 308.33 |

Changing only those three functions reduced compiler size by 323 bytes. With the complete migration the compiler went from 1,927,479 to 1,923,074 bytes and the runtime builder from 656,023 to 654,405 bytes. The V-525 and V-527 producers each generated the same bytes for each input tree. The assembled runtime objects stayed identical. All 205 conformance inputs agreed on diagnostics and on the exact successful Wasm in both debug and optimized Voyd builds.

The [linker](../../../../packages/compiler/selfhost/src/runtime_link.voyd) retains the original width of relocated operands so later offsets stay valid. The [tests](../../../../scripts/testing/selfhost.test.ts) exercise padded and out-of-range indices, truncated data, sign boundaries, ten-byte constants, subnormal rounding and signed zero. Separate comparisons checked 7,050 floating-point inputs against native conversions and all 1,112,064 Unicode scalar values against Node UTF-8 in both modes. In 1,680 binary, decimal and hexadecimal unsigned literal cases both compilers emitted identical programs and evaluation produced the expected words. Thirty out-of-range literals produced identical diagnostics.

The metadata writer still packs a row to 16 bits only after checking the high bytes. The [key mixer](../../../../packages/compiler/selfhost/src/runtime/keys.voyd) already emits Wasm shifts, XOR and multiplication. No profile identified a hot dense set that justified another representation.

The [frozen compiler benchmark](../selfhost-regression/README.md) passed the allocation, storage and linked size limits with the same results as V-525. The full-build median was 253.34 ms. Edits (191.18 ms), post-link (1,476.75 ms), several phases and peak memory (605,424 KiB before post-link) exceeded the V-524 limits. Alternating V-525 and V-527 for 15 pairs after five warmups gave a median paired change of −0.2% full and 0.0% edit. The encoding speedup had little effect on total compilation time.

## Earlier trial (V-517)

The [original trial](unsigned.json) ran before the bootstrap pin. Its probe lacked the separate batch export, so compare the rows within each run only.

| Implementation | Probe bytes | V8 µs | Wasmtime µs |
| --- | ---: | ---: | ---: |
| Division and remainder | 16,092 | 162.38 | 303.71 |
| Masks and shifts | 16,832 | 118.17 | 289.21 |
