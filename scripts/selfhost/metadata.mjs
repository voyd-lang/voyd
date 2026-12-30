// node --conditions=voyd-source --import tsx scripts/selfhost/metadata.mjs COMPILER.wasm plain|unused|expanded
// Run one lane per process so high-water RSS includes a single compiler.
import { wasmSections } from "@voyd-lang/lib/wasm-sections.js";
import assert from "node:assert/strict";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { median } from "../../apps/benchmarks/runner/stats.mjs";

const [, , path, lane] = process.argv;
assert(path && ["plain", "unused", "expanded"].includes(lane));
const sdk = await loadSelfHostedCompiler(path, { compilerCache: "none" });
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const schema = `attribute weight(n: i32 = 1, { text: String = "${"a".repeat(32768)}" }) on field`;
const template = `derive Sum for obj T
  impl T
    fn sum() -> i32
      var total = 0
      each f in T.fields where f.has(weight):
        total += $f.attr(weight).n
      total`;
const fields = list(
  16,
  (i) => (lane === "plain" ? "" : "@weight() ") + "f" + i + ": i32",
);
const types = list(64, (i) => {
  const name = "Row" + i;
  const object = "obj " + name + " { " + fields.join(", ") + " }";
  if (lane === "expanded") return "@derive(Sum)\n" + object;
  return (
    object +
    "\nimpl " +
    name +
    "\n  fn sum() -> i32\n    var total = 0\n" +
    "    total += 1\n".repeat(fields.length) +
    "    total"
  );
});
const source = [
  lane === "plain" ? "" : schema,
  lane === "expanded" ? template : "",
  ...types,
  "pub fn main() -> i32 = " +
    list(types.length, (i) => "Row" + i + "::sum()").join(" + "),
].join("\n");
const times = [];
let bytes, codeBytes, dataBytes, custom;
for (let i = 0; i < 12; i++) {
  const start = performance.now();
  const output = await sdk.compile({ source });
  if (i >= 3) times.push(performance.now() - start);
  if (!output.success) throw Error(JSON.stringify(output.diagnostics));
  bytes = output.wasm.byteLength;
  if (i === 0) {
    const sections = wasmSections(output.wasm);
    codeBytes = sections.find((s) => s.id === 10)?.bytes.length;
    dataBytes = sections.find((s) => s.id === 11)?.bytes.length;
    custom = sections
      .filter((s) => s.id === 0)
      .map((s) => [s.name, s.bytes.length]);
    assert.equal(await output.run({ entryName: "main" }), 1024);
  }
}
console.log(lane, {
  medianMs: median(times).toFixed(2),
  bytes,
  codeBytes,
  dataBytes,
  custom,
  peakMiB: (process.resourceUsage().maxRSS / 1024).toFixed(1),
});
