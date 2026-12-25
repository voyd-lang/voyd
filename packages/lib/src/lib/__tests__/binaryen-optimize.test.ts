import binaryen from "binaryen";
import { expect, it, vi } from "vitest";
import { optimizeBinaryenModule } from "../binaryen-optimize.js";

it("runs Binaryen's optimizer on the executable module", () => {
  const mod = new binaryen.Module();
  try {
    const sum = mod.i32.add(mod.i32.const(40), mod.i32.const(2));
    mod.addFunction("answer", binaryen.none, binaryen.i32, [], sum);
    mod.addFunctionExport("answer", "answer");
    const inherited = settings();
    optimizeBinaryenModule(mod);
    expect(settings()).toEqual(inherited);
    expect(mod.emitText()).toContain("(i32.const 42)");
    const module = new WebAssembly.Module(Uint8Array.from(mod.emitBinary()));
    const { answer } = new WebAssembly.Instance(module).exports;
    expect((answer as CallableFunction)()).toBe(42);
  } finally {
    mod.dispose();
  }
});

it("isolates optimization settings even if the pass throws", () => {
  const mod = new binaryen.Module();
  const original = settings();
  try {
    binaryen.setOptimizeLevel(0);
    binaryen.setShrinkLevel(2);
    binaryen.setClosedWorld(true);
    binaryen.setFastMath(true);
    binaryen.setTrapsNeverHappen(true);
    binaryen.setPassArgument("no-inline", "other.*");
    const inherited = settings();
    vi.spyOn(mod, "optimize").mockImplementation(() => {
      expect(settings()).toMatchObject({
        optimize: 1,
        shrink: 0,
        closedWorld: false,
        fastMath: false,
        traps: false,
        noInline: "fn.*",
      });
      throw new Error("pass failed");
    });
    expect(() =>
      optimizeBinaryenModule(mod, { preserveFrames: "fn.*" }),
    ).toThrow("pass failed");
    expect(settings()).toEqual(inherited);
  } finally {
    binaryen.setOptimizeLevel(original.optimize);
    binaryen.setShrinkLevel(original.shrink);
    binaryen.setClosedWorld(original.closedWorld);
    binaryen.setFastMath(original.fastMath);
    binaryen.setTrapsNeverHappen(original.traps);
    binaryen.setPassArgument("no-inline", original.noInline);
    vi.restoreAllMocks();
    mod.dispose();
  }
});

it("inlines tiny helpers while retaining large single uses and source frames", () => {
  const mod = binaryen.parseText(`(module
    (import "host" "observe" (func $observe))
    (func $tiny (call $observe))
    (func $cold (call $observe) (call $observe) (call $observe))
    (func $fn.source (call $observe) (call $observe))
    (func $large ${"(call $observe) ".repeat(64)})
    (func (export "run") (call $tiny) (call $fn.source) (call $cold) (call $large)))`);
  const original = settings();
  try {
    binaryen.setAlwaysInlineMaxSize(1024);
    binaryen.setFlexibleInlineMaxSize(1024);
    binaryen.setOneCallerInlineMaxSize(-1);
    const inherited = settings();
    optimizeBinaryenModule(mod, {
      preserveFrames: "fn.*",
      keepOutOfLine: "cold",
    });
    expect(settings()).toEqual(inherited);
    const text = mod.emitText();
    expect(text).not.toContain("(call $tiny");
    expect(text).toContain("(call $fn.source");
    expect(text).toContain("(call $cold");
    expect(text).toContain("(call $large");
    const module = new WebAssembly.Module(Uint8Array.from(mod.emitBinary()));
    const observe = vi.fn();
    const w = new WebAssembly.Instance(module, { host: { observe } });
    (w.exports.run as CallableFunction)();
    expect(observe).toHaveBeenCalledTimes(70);
  } finally {
    binaryen.setAlwaysInlineMaxSize(original.always);
    binaryen.setFlexibleInlineMaxSize(original.flexible);
    binaryen.setOneCallerInlineMaxSize(original.oneCaller);
    mod.dispose();
  }
});

it("restores the inlining limits if the final pass fails", () => {
  const mod = new binaryen.Module();
  const original = settings();
  try {
    binaryen.setAlwaysInlineMaxSize(3);
    binaryen.setFlexibleInlineMaxSize(21);
    binaryen.setOneCallerInlineMaxSize(90);
    const inherited = settings();
    vi.spyOn(mod, "runPasses").mockImplementation((passes) => {
      expect(passes).toContain("inlining");
      expect(settings()).toMatchObject({
        always: 32,
        flexible: 32,
        oneCaller: 48,
      });
      throw new Error("inlining failed");
    });
    expect(() => optimizeBinaryenModule(mod)).toThrow("inlining failed");
    expect(settings()).toEqual(inherited);
  } finally {
    binaryen.setAlwaysInlineMaxSize(original.always);
    binaryen.setFlexibleInlineMaxSize(original.flexible);
    binaryen.setOneCallerInlineMaxSize(original.oneCaller);
    vi.restoreAllMocks();
    mod.dispose();
  }
});

const settings = () => ({
  optimize: binaryen.getOptimizeLevel(),
  shrink: binaryen.getShrinkLevel(),
  closedWorld: binaryen.getClosedWorld(),
  fastMath: binaryen.getFastMath(),
  traps: binaryen.getTrapsNeverHappen(),
  noInline: binaryen.getPassArgument("no-inline"),
  always: binaryen.getAlwaysInlineMaxSize(),
  flexible: binaryen.getFlexibleInlineMaxSize(),
  oneCaller: binaryen.getOneCallerInlineMaxSize(),
});
