import { SourceMap } from "node:module";
import { describe, expect, it } from "vitest";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { compile } from "../../pipeline.js";
import type {
  FunctionView,
  IR,
  TypeId,
} from "../../semantics/codegen-view/index.js";
import { emit } from "../index.js";

const span = { file: "result.voyd", start: 26, end: 31 };
const literal = (
  value: number | bigint | string | boolean,
  type = "i32",
): Extract<IR, { kind: "literal" }> => ({ kind: "literal", value, type, span });
const get = (slot: number, type = "i32"): IR => ({
  kind: "get",
  slot,
  type,
  span,
});
const runtime = (op: string, type: TypeId, args: IR[]): IR => ({
  kind: "runtime",
  op,
  type,
  args,
  span,
});
const declare = (slot: number, value: IR): IR => ({
  kind: "set",
  slot,
  type: "void",
  span,
  value: runtime("cell", "$place", [value]),
});
const read = (slot: number): IR =>
  runtime("read", "i32", [get(slot, "$place")]);
const write = (slot: number, value: IR): IR =>
  runtime("write", "void", [get(slot, "$place"), value]);
const block = (...items: IR[]): IR => ({
  kind: "block",
  items,
  span,
  type: items.at(-1)!.type,
});
const binary = (op: string, left: IR, right: IR): IR => ({
  kind: "binary",
  op,
  left,
  right,
  type: op === "==" ? "bool" : left.type,
  span,
});
const fn = (name: string, params: TypeId[], body: IR): FunctionView => ({
  id: `$${name}`,
  exportNames: [name],
  span,
  params,
  result: body.type,
  effects: [],
  locals: [],
  body,
});

type Callable = (...args: unknown[]) => unknown;

for (const optimize of [false, true]) {
  describe(optimize ? "optimized" : "unoptimized", () => {
    it("shares one synchronous library import across native Wasm signatures", () => {
      const types = ["i32", "bool", "i64", "f32", "f64", "String"];
      const functions = types.map((type) =>
        fn("push_" + type, ["$place", type], {
          kind: "runtime",
          intrinsic: true,
          type: "void",
          op: "array_push",
          args: [get(0, "$place"), get(1, type)],
          span,
        }),
      );
      const { wasm, artifact } = emit(
        { functions, types: {}, tests: [] },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const writes: unknown[] = [];
      const exports = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          "native.array_push": (
            _ctx: unknown,
            index: number,
            place: unknown,
            value: unknown,
          ) => {
            expect(place).toBe(writes);
            writes.push([artifact.sites[index]!.inputs[1], value]);
          },
        },
      }).exports as Record<string, Callable>;
      const values = [-7, 1, (1n << 60n) + 1n, 0.5, 1.125, "Voyd"];
      for (const [i, type] of types.entries())
        exports["push_" + type]!(writes, values[i]);
      expect(writes).toEqual(types.map((t, i) => [t, values[i]]));
    });

    it("keeps bounded integer ranges in Wasm while respecting a selected iter override", () => {
      const build = (source: string) => {
        const result = compile({
          entryPath: "src/main.voyd",
          source,
          optimize,
        });
        if (!result.success)
          throw new Error(JSON.stringify(result.diagnostics));
        return new WebAssembly.Module(Uint8Array.from(result.wasm));
      };
      const sum = `pub fn sum(start: i32, end: i32) -> i32
  var total = 0
  for i in start..<end:
    total += i
  total`;
      const native = build(
        sum +
          `

pub fn count(start: i64, end: i64) -> i32
  var n = 0
  for i in start..=end:
    n += 1
    if n > 3:
      break
    if i == end:
      continue
  n`,
      );
      // Neither width needs range allocation, boxing, nor iterator imports.
      const exports = new WebAssembly.Instance(native, {
        voyd: {
          root: () => null,
          panic: () => {
            throw new Error("unexpected overflow");
          },
        },
      }).exports as Record<string, Callable>;
      expect(exports.sum!(-3, 1)).toBe(-6);
      const max = (1n << 63n) - 1n;
      expect(exports.count!(max - 1n, max)).toBe(2);
      expect(exports.count!(max, max - 1n)).toBe(0);

      const custom = build(
        sum +
          `

impl Range<i32>
  fn iter(self) -> Iterator<i32>
    [42].iter()`,
      );
      expect(
        WebAssembly.Module.imports(custom).map((item) => item.name),
      ).toContain("array");
    });

    it("promotes a local cell while preserving effects inside a nested assignment", () => {
      const body = block(
        declare(1, runtime("seed", "i32", [get(0)])),
        write(
          1,
          block(
            write(1, runtime("step", "i32", [read(1)])),
            binary("+", read(1), literal(1)),
          ),
        ),
        read(1),
      );
      const local = { ...fn("local", ["i32"], body), locals: ["$place"] };
      const before = structuredClone(local);
      const { wasm, artifact } = emit(
        { functions: [local], types: {}, tests: [] },
        { optimize },
      );
      expect(local).toEqual(before);
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const trace: unknown[] = [];
      const observe =
        (name: string) => (_ctx: unknown, index: number, pack: unknown) => {
          const value = Number(exports.$at!(pack, 0));
          trace.push([name, value, artifact.sites[index]]);
          return value + 1;
        };
      // Instantiation would fail if any cell, read or write import remained.
      const exports = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          box_i32: Number,
          unbox_i32: Number,
          seed: observe("seed"),
          step: observe("step"),
          panic: () => {
            throw new Error("unexpected overflow");
          },
        },
      }).exports as Record<string, Callable>;
      expect(exports.local!(39)).toBe(42);
      const site = { span, type: "i32", inputs: ["i32"] };
      expect(trace).toEqual([
        ["seed", 39, site],
        ["step", 40, site],
      ]);
    });

    it("keeps the address of a loaned cell even inside a promoted local's assignment", () => {
      const bump = fn(
        "bump",
        ["$place"],
        write(0, binary("+", read(0), literal(1))),
      );
      const loan: IR = {
        kind: "call",
        target: bump.id,
        type: "void",
        args: [get(0, "$place")],
        span,
      };
      const body = block(
        declare(0, literal(1)),
        declare(1, literal(10)),
        write(1, block(loan, binary("+", read(0), read(1)))),
        binary("+", read(1), read(0)),
      );
      const caller = {
        ...fn("caller", [], body),
        locals: ["$place", "$place"],
      };
      const { wasm } = emit(
        { functions: [caller, bump], types: {}, tests: [] },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const cells: { value: unknown }[] = [];
      const at = (pack: unknown, index: number) => exports.$at!(pack, index);
      const cell = (pack: unknown) => at(pack, 0) as (typeof cells)[number];
      const exports = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          box_i32: Number,
          unbox_i32: Number,
          cell: (_ctx: unknown, _site: number, pack: unknown) => {
            const storage = { value: at(pack, 0) };
            cells.push(storage);
            return storage;
          },
          read: (_ctx: unknown, _site: number, pack: unknown) =>
            cell(pack).value,
          write: (_ctx: unknown, _site: number, pack: unknown) => {
            cell(pack).value = at(pack, 1);
          },
          panic: () => {
            throw new Error("unexpected overflow");
          },
        },
      }).exports as Record<string, Callable>;
      expect(exports.caller!()).toBe(14);
      expect(cells).toEqual([{ value: 2 }]);
    });

    it("emits floating-point math operations without crossing the host boundary", () => {
      const operations = [
        ["abs", -2.5, 2.5],
        ["sqrt", 2, Math.SQRT2],
        ["ceil", 2.5, 3],
        ["floor", -2.5, -3],
        ["trunc", -2.5, -2],
        ["nearest", 3.5, 4],
      ] as const;
      const widths = ["f32", "f64"];
      const functions = widths.flatMap((type) => [
        ...operations.map(([op]) =>
          fn(`${type}_${op}`, [type], {
            kind: "unary",
            op,
            type,
            span,
            value: get(0, type),
          }),
        ),
        ...["min", "max"].map((op) =>
          fn(
            `${type}_${op}`,
            [type, type],
            binary(op, get(0, type), get(1, type)),
          ),
        ),
      ]);
      const { wasm, artifact } = emit(
        { functions, types: {}, tests: [] },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      expect(artifact.sites).toEqual([]);
      const { exports } = new WebAssembly.Instance(module, {
        voyd: { root: () => null },
      });
      for (const [op, input, result] of operations) {
        expect((exports[`f32_${op}`] as Callable)(input)).toBe(
          Math.fround(result),
        );
        expect((exports[`f64_${op}`] as Callable)(input)).toBe(result);
      }
      for (const type of widths) {
        expect((exports[`${type}_min`] as Callable)(-0, 0)).toBe(-0);
        expect((exports[`${type}_max`] as Callable)(0, -0)).toBe(0);
      }
    });

    it("maps an emitted opcode back to UTF-16 source coordinates without embedding source", () => {
      const file = 'src/pi-"λ".voyd';
      const source = "pub fn result() -> i32\r\n  42";
      const span = { file, start: source.indexOf("42"), end: source.length };
      const result = fn("result", [], { ...literal(42), span });
      const debugName = "answers::result";
      const { wasm } = emit(
        { functions: [{ ...result, span, debugName }], tests: [], types: {} },
        { optimize, sources: new Map([[file, source]]) },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const [names] = WebAssembly.Module.customSections(module, "name");
      expect(new TextDecoder().decode(names)).toContain(debugName);
      expect(WebAssembly.Module.exports(module).map((x) => x.name)).toContain(
        result.id,
      );
      const [section] = WebAssembly.Module.customSections(
        module,
        "sourceMappingURL",
      );
      const bytes = new Uint8Array(section!);
      const offset = bytes.findIndex((byte) => byte < 128) + 1;
      const url = new TextDecoder().decode(bytes.subarray(offset));
      const map = JSON.parse(
        decodeURIComponent(url.slice(url.indexOf(",") + 1)),
      );
      expect(map.sourcesContent).toBeUndefined();
      const constant = wasm.findIndex(
        (byte, i) => byte === 0x41 && wasm[i + 1] === 42,
      );
      expect(new SourceMap(map).findEntry(0, constant)).toMatchObject({
        originalSource: file,
        originalLine: 1,
        originalColumn: 2,
      });
    });

    it("preserves the GC pack and source site on synchronous and suspending calls", async () => {
      const args = [
        literal(-7),
        literal("字", "String"),
        literal(2n ** 60n + 3n, "i64"),
        literal(true, "bool"),
      ];
      const body: IR = {
        kind: "runtime",
        op: "perform",
        args,
        type: "i32",
        span,
      };
      const { wasm, artifact } = emit(
        { functions: [fn("performOp", [], body)], tests: [], types: {} },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const [metadata] = WebAssembly.Module.customSections(module, ABI_SECTION);
      expect(JSON.parse(new TextDecoder().decode(metadata))).toEqual(artifact);

      // Use the raw ABI rather than the SDK. Both paths must read the same
      // opaque GC array, in order, with no replay when a JSPI wait resolves.
      const trace: unknown[] = [];
      const perform = (ctx: unknown, index: number, pack: unknown) => {
        const values = Array.from(
          { length: Number(exports.$len!(pack)) },
          (_, i) => exports.$at!(pack, i),
        );
        trace.push([ctx, artifact.sites[index], values]);
        return 42;
      };
      const jspi = WebAssembly as typeof WebAssembly & {
        Suspending: new (fn: Callable) => WebAssembly.ImportValue;
        promising(fn: Callable): (...args: unknown[]) => Promise<unknown>;
      };
      const instance = new WebAssembly.Instance(module, {
        voyd: {
          root: () => 0,
          sync: Number,
          box_i32: Number,
          box_bool: Boolean,
          box_i64: BigInt,
          unbox_i32: Number,
          string: (_ctx: unknown, i: number) => artifact.sites[i]?.name,
          perform: new jspi.Suspending(async (ctx, i, pack) => {
            await Promise.resolve();
            return perform(ctx, Number(i), pack);
          }),
          sync_perform: perform,
        },
      });
      const exports = instance.exports as Record<string, Callable>;
      expect(await jspi.promising(exports.performOp!)()).toBe(42);
      expect(exports.$performOp!(1)).toBe(42);
      const site = { span, inputs: args.map((arg) => arg.type), type: "i32" };
      expect(trace).toEqual(
        [0, 1].map((ctx) => [ctx, site, args.map((arg) => arg.value)]),
      );
    });

    it("counts ordinary recursive frames and reuses a tail frame after staging parameters", () => {
      const recursive = (tail: boolean): FunctionView => {
        const name = tail ? "tail" : "ordinary";
        const [n, a, b] = [get(0), get(1), get(2)] as const;
        const call: IR = {
          kind: "call",
          target: `$${name}`,
          args: [binary("-", n, literal(1)), b, a],
          type: "i32",
          span,
        };
        return fn(name, ["i32", "i32", "i32"], {
          kind: "if",
          condition: binary("==", n, literal(0)),
          yes: { kind: "return", value: a, type: "never", span },
          no: tail ? call : binary("+", call, literal(1)),
          type: "i32",
          span,
        });
      };
      const done = binary("==", get(0), literal(0));
      const dec = binary("-", get(0), literal(1));
      const unit: IR = { kind: "literal", type: "void", value: null, span };
      const run = fn("run", ["i32"], {
        kind: "block",
        type: "void",
        span,
        items: [
          {
            kind: "if",
            condition: done,
            type: "void",
            yes: unit,
            no: {
              kind: "call",
              target: "$run",
              args: [dec],
              type: "void",
              span,
            },
            span,
          },
          unit,
        ],
      });
      const check = fn(
        "check",
        ["i32"],
        binary("or", done, {
          kind: "call",
          target: "$check",
          args: [dec],
          type: "bool",
          span,
        }),
      );
      const functions = [recursive(true), recursive(false), run, check];
      const { wasm } = emit(
        { functions, types: {}, tests: [] },
        { instrument: true, optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      let depth = 0;
      let peak = 0;
      const instance = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          enter: () => {
            peak = Math.max(peak, ++depth);
          },
          leave: () => {
            depth--;
          },
          panic: () => {
            throw new Error("unexpected overflow");
          },
        },
      });
      const exports = instance.exports as Record<string, Callable>;
      expect(exports.tail!(1000, 42, 3)).toBe(42);
      expect(exports.run!(50)).toBeUndefined();
      expect(exports.check!(50)).toBe(1);
      expect([depth, peak]).toEqual([0, 1]);
      expect(exports.ordinary!(17, 42, 3)).toBe(20);
      expect([depth, peak]).toEqual([0, 18]);
    });

    it("lowers a never-returning call inside a value-producing branch", () => {
      const stop = fn("stop", [], {
        kind: "runtime",
        op: "panic",
        type: "never",
        args: [],
        span,
        data: { name: "stop" },
      });
      const check = fn("guard", ["bool"], {
        kind: "if",
        condition: get(0, "bool"),
        type: "i32",
        span,
        yes: literal(42),
        no: { kind: "call", target: stop.id, type: "never", args: [], span },
      });
      const { wasm } = emit(
        { functions: [stop, check], tests: [], types: {} },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const { guard } = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          panic: () => {
            throw new Error("stop");
          },
        },
      }).exports as Record<string, Callable>;
      expect(guard!(1)).toBe(42);
      expect(() => guard!(0)).toThrow("stop");
    });

    it("classifies signed i64 guard failures at the operation's source span", () => {
      const functions = ["+", "-", "*", "/", "%"].map((op, i) =>
        fn(`op${i}`, ["i64", "i64"], binary(op, get(0, "i64"), get(1, "i64"))),
      );
      const { wasm, artifact } = emit(
        { functions, types: {}, tests: [] },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const instance = new WebAssembly.Instance(module, {
        voyd: {
          root: () => null,
          panic: (_ctx: unknown, i: number) => {
            expect(artifact.sites[i]?.span).toEqual(span);
            throw new Error(artifact.sites[i]?.name);
          },
        },
      });
      const exports = instance.exports as Record<string, Callable>;
      const min = -(2n ** 63n);
      const max = -min - 1n;
      expect(exports.op0!(max, min)).toBe(-1n);
      expect(exports.op1!(min, min)).toBe(0n);
      expect(exports.op2!(min, 1n)).toBe(min);
      expect(exports.op3!(max, -1n)).toBe(-max);
      expect(exports.op4!(min, -1n)).toBe(0n);
      expect(() => exports.op0!(max, 1n)).toThrow(/overflow/);
      expect(() => exports.op1!(min, 1n)).toThrow(/overflow/);
      expect(() => exports.op2!(-1n, min)).toThrow(/overflow/);
      expect(() => exports.op2!(min, -1n)).toThrow(/overflow/);
      expect(() => exports.op2!(min, 3n)).toThrow(/overflow/);
      expect(() => exports.op3!(min, -1n)).toThrow(/overflow/);
      expect(() => exports.op4!(7n, 0n)).toThrow(/zero/);
    });
  });
}
