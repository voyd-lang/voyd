import binaryen from "binaryen";
import { expect, it } from "vitest";
import { VOYD_BINARYEN_FEATURES } from "../binaryen-features.js";
import { defineFixedArray } from "../binaryen-gc/index.js";

it("uses one GC layout for construction, function parameters and typed reads", () => {
  const mod = new binaryen.Module();
  try {
    mod.setFeatures(VOYD_BINARYEN_FEATURES);
    const values = defineFixedArray(mod, binaryen.i64, "Values");
    const ref = () => mod.local.get(0, values.type);
    const last = mod.i32.sub(values.length(ref()), mod.i32.const(1));
    mod.addFunction(
      "last",
      values.type,
      binaryen.i64,
      [],
      values.get(ref(), last),
    );
    const locals: binaryen.Type[] = [];
    const prefix = Array.from({ length: 10_000 }, () => mod.i64.const(0, 0));
    const array = values.create(
      [...prefix, mod.local.get(0, binaryen.i64)],
      (type) => locals.push(type),
    );
    mod.addFunction(
      "run",
      binaryen.i64,
      binaryen.i64,
      locals,
      mod.call("last", [array], binaryen.i64),
    );
    mod.addFunctionExport("run", "run");

    const module = new WebAssembly.Module(Uint8Array.from(mod.emitBinary()));
    const { run } = new WebAssembly.Instance(module).exports;
    expect((run as CallableFunction)(2n ** 62n + 17n)).toBe(2n ** 62n + 17n);
  } finally {
    mod.dispose();
  }
});
