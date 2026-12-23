# Binaryen GC arrays

Voyd passes runtime arguments to the host in a WasmGC array.
The host treats the array as opaque and calls the generated Wasm accessors
to inspect it. This keeps each call independent even across a suspension.

`defineFixedArray` creates a layout for one Binaryen module. Use the returned
`type` in signatures, then build expressions with `create`, `length` and
`get`. Each expression belongs to that same module. Large packs are filled in
chunks before being handed to the host. The local allocator in the example
accounts for the function's one parameter.

```js
import binaryen from "binaryen";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import { defineFixedArray } from "@voyd-lang/lib/binaryen-gc/index.js";

const mod = new binaryen.Module();
try {
  mod.setFeatures(VOYD_BINARYEN_FEATURES);
  const args = defineFixedArray(mod, binaryen.externref, "Arguments");
  const locals = [];
  const pack = args.create([mod.local.get(0, binaryen.externref)], (type) => locals.push(type));
  const first = args.get(pack, mod.i32.const(0));
  mod.addFunction("first", binaryen.externref, binaryen.externref, locals, first);
  mod.addFunctionExport("first", "first");
  const wasm = mod.emitBinary();
  const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm));
  console.log(instance.exports.first("hello"));
} finally {
  mod.dispose();
}
```
