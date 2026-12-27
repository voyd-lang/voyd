// Build the candidate in memory. Until the bootstrap seed is pinned the
// compiler and the runtime builder must still use the previous subset.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { binary } from "../../apps/benchmarks/wasmtime/build.mjs";
import { buildRoot, compile, compilerSources, diagnostics } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { assembleRuntime, runtimeSources } from "./runtime.mjs";

const out = "apps/benchmarks/out/encoders";
const compiler = readFileSync(join(buildRoot, "stage3.wasm"));
const runtime = readFileSync(join(buildRoot, "runtime.wasm"));
const instrumented = readFileSync(join(buildRoot, "runtime-instrumented.wasm"));
const sdk = await loadSelfHostedCompiler(join(buildRoot, "stage3.wasm"));
const original = compilerSources().files.find(
  (f) => f.file === "/src/binary.voyd",
).source;
const previous = original.slice(
  original.indexOf("pub fn unsigned("),
  original.indexOf("pub fn blob("),
);
assert.match(previous, /pub fn word\(/);
const candidate = `pub fn unsigned(~out: ByteBuffer, n: i32) -> void
  var v = to_u32(n)
  while v >= 128:
    out.push(to_i32(bit_or(bit_and(v, 127u32), 128u32)))
    v = shift_right_logical(v, 7)
  out.push(to_i32(v))

pub fn signed(~out: ByteBuffer, n: i64) -> void
  var v = n
  while true:
    let low = to_i32(bit_and(v, 127i64))
    v = shift_right_arithmetic(v, 7)
    if (v == 0i64 and low < 64) or (v == -1i64 and low >= 64):
      out.push(low)
      return
    out.push(bit_or(128, low))

pub fn word(~out: ByteBuffer, n: i32) -> void
  let v = to_u32(n)
  out.push(to_i32(bit_and(v, 255u32)))
  out.push(to_i32(bit_and(shift_right_logical(v, 8), 255u32)))
  out.push(to_i32(bit_and(shift_right_logical(v, 16), 255u32)))
  out.push(to_i32(shift_right_logical(v, 24)))

`;
const probe = `pub fn leb_signed(n: i64) -> Bytes
  var out = ByteBuffer()
  signed(~out, n)
  out.as_bytes()

pub fn positive(n: i32) -> Bytes
  var out = ByteBuffer()
  unsigned(~out, n)
  word(~out, n)
  out.as_bytes()

pub fn encode(n: i32) -> i32
  var out = ByteBuffer()
  for i in 0..n:
    let x = i * 524287
    unsigned(~out, x)
    signed(~out, to_i64(x) * 65537i64 - 70368744177664i64)
    word(~out, x)
  let bytes = out.as_bytes()
  bytes.len() + bytes.at(bytes.len() - 1)
`;

const build = async (driver, request, replacement) => {
  if (replacement) {
    const file = request.files.find((f) => f.file === "/src/binary.voyd");
    assert.equal(file.source, original);
    file.source = original.replace(previous, replacement);
  }
  const result = await compile({ compiler: driver, runtime, request });
  assert(result.success, diagnostics(request, result));
  assert.deepEqual(
    WebAssembly.Module.imports(new WebAssembly.Module(result.wasm)),
    [],
  );
  return Buffer.from(result.wasm);
};
const stage2 = await build(compiler, compilerSources(), candidate);
const stage3 = await build(stage2, compilerSources(), candidate);
assert(stage2.equals(stage3), "Trial compiler did not reproduce itself");
assert(
  compiler.equals(await build(stage3, compilerSources())),
  "Trial changed bytes of the original compiler",
);
const rebuilt = await assembleRuntime(
  await build(stage3, runtimeSources(), candidate),
);
assert(runtime.equals(rebuilt.runtime), "Trial changed runtime bytes");
assert(
  instrumented.equals(rebuilt.instrumented),
  "Trial changed instrumented runtime bytes",
);

const signed = new Set(),
  positive = new Set();
for (let bit = 0n; bit <= 63n; bit++) {
  for (const offset of [-1n, 0n, 1n]) {
    const value = (1n << bit) + offset;
    if (value < 1n << 31n) positive.add(Number(value));
    for (const n of [value, -value])
      if (n === BigInt.asIntN(64, n)) signed.add(n);
  }
}
function leb(n, signed) {
  const out = [];
  for (;;) {
    const low = Number(n & 127n);
    n >>= 7n;
    if (n === (signed && low & 64 ? -1n : 0n)) return [...out, low];
    out.push(low | 128);
  }
}
const n = 4096,
  warmup = 100,
  samples = 101;
const report = {
  node: process.version,
  v8: process.versions.v8,
  n,
  warmup,
  samples,
  signed: signed.size,
  positive: positive.size,
  compiler: fingerprint(compiler),
  trial: fingerprint(stage3),
  compilerBytes: compiler.length,
  trialBytes: stage3.length,
  runtime: fingerprint(runtime),
  instrumented: fingerprint(instrumented),
  programs: {},
};
execFileSync(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "apps/benchmarks/wasmtime/Cargo.toml",
    "--target-dir",
    "apps/benchmarks/build/wasmtime",
  ],
  { stdio: "inherit" },
);
mkdirSync(out, { recursive: true });
const median = (times) =>
  Number(
    times
      .slice(warmup)
      .sort((a, b) => a - b)
      [Math.floor(samples / 2)].toFixed(2),
  );
let expected;
for (const [name, body] of Object.entries({ previous, candidate })) {
  const result = await sdk.compile({
    source: body.replaceAll("pub fn", "fn") + probe,
    optimizationLevel: "voyd",
  });
  assert(result.success, JSON.stringify(result.diagnostics));
  for (const value of signed) {
    const bytes = await result.run({ entryName: "leb_signed", args: [value] });
    assert.deepEqual(
      Array.from(bytes),
      leb(value, true),
      name + " signed " + value,
    );
  }
  for (const value of positive) {
    const bytes = await result.run({ entryName: "positive", args: [value] });
    const word = Buffer.alloc(4);
    word.writeUInt32LE(value);
    assert.deepEqual(
      Array.from(bytes),
      [...leb(BigInt(value), false), ...word],
      name + " positive " + value,
    );
  }
  const file = join(out, name + ".wasm");
  writeFileSync(file, result.wasm);
  const encode = new WebAssembly.Instance(new WebAssembly.Module(result.wasm))
    .exports.encode;
  expected ??= encode(n);
  const times = [];
  for (let i = 0; i < warmup + samples; i++) {
    const start = performance.now();
    const sum = encode(n);
    times.push((performance.now() - start) * 1000);
    assert.equal(sum, expected);
  }
  const native = JSON.parse(
    execFileSync(
      binary,
      ["scalar", file, "encode", String(n), String(warmup + samples)],
      { encoding: "utf8" },
    ),
  );
  assert.deepEqual(native.sums, Array(warmup + samples).fill(expected));
  report.programs[name] = {
    bytes: result.wasm.length,
    checksum: expected,
    v8MedianUs: median(times),
    wasmtimeMedianUs: median(native.us),
  };
}
const output = JSON.stringify(report, null, 2);
writeFileSync(join(out, "results.json"), output + "\n");
console.log(output);
