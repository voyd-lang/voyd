// Count WasmGC constructions during one closed rebuild, without using
// the compiler's storage instrumentation or timing the modified module.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { blob, concat, u32, utf8 } from "@voyd-lang/lib/wasm-sections.js";
import { buildRoot, compilerSources, compile } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { observeInstances, probeModule } from "./wasm-probes.mjs";

const { values } = parseArgs({
  options: {
    stage: { type: "string", default: buildRoot },
    request: { type: "string" },
  },
});
const bytes = readFileSync(join(values.stage, "stage3.wasm"));
const runtime = readFileSync(join(values.stage, "runtime.wasm"));
const request = values.request
  ? JSON.parse(readFileSync(values.request, "utf8"))
  : compilerSources();
const expected = await compile({
  compiler: new WebAssembly.Module(bytes),
  request,
  runtime,
});
assert(expected.success, JSON.stringify(expected.diagnostics));
if (!values.request) assert(bytes.equals(expected.wasm), "Fixed point changed");

const sites = JSON.parse(
  execFileSync(
    "cargo",
    [
      "run",
      "--locked",
      "--quiet",
      "--manifest-path",
      "native/Cargo.toml",
      "-p",
      "voyd-abi",
      "--example",
      "allocation_sites",
    ],
    { input: bytes, encoding: "utf8" },
  ),
);
assert(sites.length, "Missing WasmGC allocation sites");
const { append, build } = probeModule(bytes);
const names = [...new Set(sites.map(([, name]) => name))];
const first = append(
  6,
  ...names.map(() => Uint8Array.of(0x7e, 1, 0x42, 0, 0x0b)), // mutable i64 = 0
);
append(
  7,
  ...names.map((name, i) =>
    concat([blob(utf8("@" + name)), Uint8Array.of(3), u32(first + i)]),
  ),
);
// Increment above the current stack immediately after each construction.
const increments = names.map((_, i) => {
  const index = u32(first + i);
  return concat([
    Uint8Array.of(0x23),
    index, // global.get
    Uint8Array.of(0x42, 1, 0x7c, 0x24),
    index, // i64.const 1, i64.add, global.set
  ]);
});
const compiler = build(
  sites.map(([offset, name]) => ({
    offset,
    instructions: increments[names.indexOf(name)],
  })),
);
let fields;
const restore = observeInstances(compiler, (exports) => {
  assert(!fields, "Expected a single compiler instance");
  fields = exports;
});
try {
  const measured = await compile({ compiler, request, runtime });
  assert(measured.success, JSON.stringify(measured.diagnostics));
  assert(
    Buffer.from(expected.wasm).equals(measured.wasm),
    "Probe changed output",
  );
} finally {
  restore();
}
const counts = Object.fromEntries(
  names.map((name) => [name, Number(fields["@" + name].value)]),
);
console.log(
  JSON.stringify(
    {
      compiler: fingerprint(bytes),
      runtime: fingerprint(runtime),
      source: fingerprint(JSON.stringify(request)),
      output: fingerprint(expected.wasm),
      sites: sites.length,
      counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
    },
    null,
    2,
  ),
);
