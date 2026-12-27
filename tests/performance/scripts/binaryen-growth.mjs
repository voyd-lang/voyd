// Run as a standalone process. The SDK must use the same Binaryen
// instance both before and after its Emscripten heap changes size.
import assert from "node:assert/strict";
import binaryen from "binaryen";
import { createSdk } from "@voyd-lang/sdk";

// Repeating an identical input must exercise Binaryen at every size.
const sdk = createSdk({ compilerCache: "none" });
const source = `trait Answer
  resume fn get(self) -> i32

pub fn main(): Answer -> i32
  var values = Dict<i32, i32>()
  values.set(1, 40)
  let answer = Answer::get()
  (values.get(1) ?? 0) + answer
`;

const modules = [];
const resizes = [];
const grow = WebAssembly.Memory.prototype.grow;
try {
  WebAssembly.Memory.prototype.grow = function (pages) {
    const old = this.buffer;
    const before = old.byteLength;
    const result = grow.call(this, pages);
    resizes.push({
      before,
      after: this.buffer.byteLength,
      detached: old.detached,
    });
    return result;
  };
  for (const mib of [0, 32, 64, 128, 192]) await stress(mib);
} finally {
  WebAssembly.Memory.prototype.grow = grow;
}
console.table(resizes);
assert(
  resizes.some(({ detached }) => detached),
  "No detached buffers exercised",
);

// Delay instantiation until all resizing is complete. Leaking a view into
// the compiler heap instead of owning the emitted bytes would fail here.
for (const bytes of modules) {
  assert(WebAssembly.validate(bytes));
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  const request = wasm.main();
  assert.equal(wasm.$status(request), 1);
  const result = wasm.$resume(request, wasm["$box.i32"](2));
  assert.equal(wasm["$unbox.i32"](result), 42);
}
console.log("Validated and resumed", modules.length, "WasmGC modules.");

async function stress(mib) {
  const builder = new binaryen.TypeBuilder(1);
  builder.setArrayType(0, binaryen.eqref, binaryen.notPacked, true);
  // Only this probe uses the allocator. Force growth with a live GC type
  // builder and keep the allocation live during both compilation modes.
  const pointer = mib ? binaryen._malloc(mib * 1024 * 1024) : 0;
  if (mib) assert(pointer);
  try {
    const [heap] = builder.buildAndDispose();
    assert(binaryen.getTypeFromHeapType(heap, true));
    for (const optimize of [false, true]) {
      const result = await sdk.compile({
        source,
        optimize,
        emitWasmText: true,
      });
      assert(result.success, JSON.stringify(result.diagnostics));
      assert.match(result.wasmText, /\(module\b/);
      modules.push(result.wasm);
    }
  } finally {
    if (pointer) binaryen._free(pointer);
  }
}
