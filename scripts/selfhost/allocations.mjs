// Count WasmGC constructions during one closed rebuild, without using
// the compiler's storage instrumentation or timing the modified module.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { allocationProbe } from "./allocation-probe.mjs";
import { buildRoot, compilerSources, compile } from "./driver.mjs";
import { fingerprint } from "./inputs.mjs";
import { observeInstances } from "./wasm-probes.mjs";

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

const { names, sites, instrumented } = allocationProbe(bytes);
const compiler = new WebAssembly.Module(instrumented);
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
      sites,
      counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
    },
    null,
    2,
  ),
);
