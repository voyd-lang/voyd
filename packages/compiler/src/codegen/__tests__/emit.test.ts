import { SourceMap } from "node:module";
import { describe, expect, it } from "vitest";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { compile, levels } from "./fixture.js";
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
type Instance = Record<string, Callable>;
const instantiate = (module: WebAssembly.Module) => {
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  return new WebAssembly.Instance(module).exports as Instance;
};
function decode(w: Instance, text: unknown) {
  const bytes = Uint8Array.from({ length: Number(w.$byteLen(text)) }, (_, i) =>
    Number(w.$byte(text, i)),
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function panic(w: Instance, run: () => unknown, expected: RegExp) {
  expect(run).toThrow(WebAssembly.RuntimeError);
  const site = Number(w.$panicSite());
  expect(site).toBeGreaterThanOrEqual(0);
  expect(decode(w, w.$panicMessage())).toMatch(expected);
  w.$resetPanic();
  expect(w.$panicSite()).toBe(-1);
  return site;
}

for (const level of levels) {
  const optimize = level !== "none";
  describe(level, () => {
    if (optimize) {
      it("pools source literals and widens the reflection image for large UTF-8 offsets", async () => {
        for (const [text, array] of [
          ["small", "Meta16"],
          ["λ".repeat(32_768), "Ints"],
        ] as const) {
          const result = await compile({
            entryPath: "src/main.voyd",
            level,
            emitWasmText: true,
            source: `pub fn text() -> String = "${text}"`,
          });
          if (!result.success)
            throw new Error(JSON.stringify(result.diagnostics));
          expect(result.wasmText).toContain("(array.new_data $" + array + " ");
          const w = instantiate(
            new WebAssembly.Module(Uint8Array.from(result.wasm)),
          );
          const literal = w.text();
          expect(w.text()).toBe(literal);
          expect(w.$byteLen(literal)).toBe(Buffer.byteLength(text));
          expect(w.$byte(literal, Buffer.byteLength(text) - 1)).toBe(
            Buffer.from(text).at(-1),
          );
        }
      });

      it("initializes scalar diagnostics lazily and reuses them after reset", async () => {
        const result = await compile({
          entryPath: "src/main.voyd",
          level,
          emitWasmText: true,
          source: "pub fn part(n: i32) -> i32 = 42 / n",
        });
        if (!result.success)
          throw new Error(JSON.stringify(result.diagnostics));
        expect(result.wasmText).not.toContain("(start ");
        const w = instantiate(
          new WebAssembly.Module(Uint8Array.from(result.wasm)),
        );
        for (let i = 0; i < 2; i++) {
          expect(w.part(1)).toBe(42);
          panic(w, () => w.part(0), /division by zero/i);
        }
      });
    }

    it("keeps constants, guarded updates and closed callbacks on the direct ABI", async () => {
      const result = await compile({
        entryPath: "src/main.voyd",
        level,
        source: `obj Pair { x: i32, y: i32 }
pub fn rotate(n: i32) -> i32
  var p = Pair { x: 1, y: 2 }
  for i in 0..<n:
    p = Pair { x: p.y, y: p.x + i }
  p.x * 10 + p.y

let offset = 1
fn apply(f: fn(i32) -> i32) -> i32 = f(39)
pub fn main() -> i32
  let cell = Ref(apply((n: i32) => n + offset))
  cell.update() do(~v):
    v += 2
  cell.get()`,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      const { wasm, artifact } = result;
      const w = instantiate(new WebAssembly.Module(Uint8Array.from(wasm)));
      expect(artifact.exports.main?.suspending).toBeUndefined();
      for (const id of Object.keys(artifact.functions))
        expect(Object.hasOwn(w, id)).toBe(false);
      expect(w).not.toHaveProperty("$resume");
      expect(w.main()).toBe(42);
      expect(w.main()).toBe(42);
      expect(w.rotate(1)).toBe(21);
      expect(w.rotate(2)).toBe(13);
    });

    it("retains the generic callback ABI alongside a scalar entry for a host effect", async () => {
      const result = await compile({
        entryPath: "src/main.voyd",
        level,
        source: `@effect(id: "test.job")
trait Job
  @operation(id: "test.job.run")
  fn run(self, work: fn(i32) -> i32) -> i32
  @operation(id: "test.job.later")
  fn later(self, work: fn(i32): Read -> i32) -> i32

@effect(id: "test.read")
trait Read
  @operation(id: "test.read.value")
  fn value(self, key: i32) -> i32

pub fn later(offset: i32): Job -> i32
  Job::later((key: i32) => Read::value(key) + offset)

pub fn main(offset: i32): Job -> i32
  Job::run((n: i32) => n + offset)`,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      const { wasm, artifact } = result;
      const w = instantiate(new WebAssembly.Module(Uint8Array.from(wasm)));
      const request = w.main(2);
      const fn = w.$at(w.$args(request), 0);
      const captures = w.$captures(fn);
      const target = Number(w.$target(fn));
      const { callback } = artifact.functions[artifact.strings[target]];
      if (optimize) {
        expect(callback).toMatchObject({ version: 1, captures: 1 });
        expect(w[callback!.scalar!](captures, 40)).toBe(42);
      } else expect(callback).toBeUndefined();
      const args = w.$vec(2);
      w.$put(args, 0, w.$at(captures, 0));
      w.$put(args, 1, w["$box.i32"](40));
      expect(w["$unbox.i32"](w.$resume(request, w.$apply(target, args)))).toBe(
        42,
      );

      const next = w.later(2);
      const closure = w.$at(w.$args(next), 0);
      const signature =
        artifact.functions[artifact.strings[Number(w.$target(closure))]];
      expect(signature.callback).toBeUndefined();
      const entry = signature.request;
      if (optimize) {
        expect(entry).toMatchObject({ version: 1, captures: 1 });
        const read = w[entry!.start](w.$captures(closure), 12);
        expect(w.$status(read)).toBe(1);
        expect(w["$unbox.i32"](w.$at(w.$args(read), 0))).toBe(12);
        const done = w.$resume(read, w["$box.i32"](40));
        expect(w.$status(done)).toBe(0);
        expect(w[entry!.project](done)).toBe(42);
        expect(w["$unbox.i32"](w.$resume(next, done))).toBe(42);
      } else {
        expect(entry).toBeUndefined();
        w.$cancel(next);
      }
    });

    it("specializes value witnesses before planning direct and resumable calls", async () => {
      const source = `trait Score
  fn points(self) -> i32
impl Score for i32
  fn points(self) -> i32 = self
impl Score for f64
  fn points(self) -> i32 = self.to_i32() + 1

trait Twice
  fn twice(self) -> i32
impl Twice for Score
  fn twice(self) -> i32 = self.points() * 2

fn double(value: Twice) -> i32 = value.twice()
pub fn nested() -> i32
  let base: Score = 20
  let saved = base
  let other: Score = 10.0
  saved.points() + double(other)

trait Total
  fn total(self) -> i32
  fn bump(~self) -> void
obj Holder { n: i32 }
impl Total for Holder
  fn total(self) -> i32 = self.n
  fn bump(~self) -> void
    self.n += 1

fn invoke(value: Total) -> i32 = value.total()
pub fn projected() -> i32
  var base: Total & { n: i32 } = Holder { n: 20 }
  let wrapped: Total & { n: Score } = base
  base.bump()
  invoke(wrapped) + wrapped.n.points() + base.total()

trait Wait
  resume fn answer(self, n: i32) -> i32
trait Respond
  fn compute(self, n: i32): Wait -> i32
impl Respond for i32
  fn compute(self, n: i32): Wait -> i32 = Wait::answer(self + n)

pub fn compute(value: Respond): Wait -> i32 = value.compute(Wait::answer(1))
pub fn paused(): Wait -> i32 = compute(40)

trait Hop
  fn next(self) -> i32
impl Hop for i32
  fn next(self) -> i32
    if self == 0 then: 42 else: go(self - 1)
fn go(value: Hop) -> i32 = value.next()
pub fn tail(n: i32) -> i32 = go(n)`;
      const result = await compile({
        entryPath: "src/main.voyd",
        source,
        level,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      const { artifact, wasm } = result;
      const w = instantiate(new WebAssembly.Module(Uint8Array.from(wasm)));
      const dispatches = artifact.sites
        .filter((site) => site.op === "dispatch")
        .map(({ span }) => source.slice(span.start, span.end));
      expect(dispatches).toEqual(
        expect.arrayContaining([
          "self.points()",
          "wrapped.n.points()",
          "base.bump()",
        ]),
      );
      for (const call of [
        "saved.points()",
        "value.twice()",
        "value.total()",
        "value.compute(Wait::answer(1))",
        "value.next()",
      ])
        expect(dispatches.includes(call), call).toBe(!optimize);

      // One call stops at a trait-on-trait implementation. Another must
      // skip the outer field adapter and reach the original copied Holder.
      expect(w.nested()).toBe(42);
      expect(w.projected()).toBe(61);
      expect(!!artifact.exports.tail?.suspending).toBe(!optimize);
      const tail = w.tail(1024);
      expect(optimize ? tail : w["$unbox.i32"](tail)).toBe(42);

      // Both the argument and the target can suspend. Each runs once.
      let outcome = w.paused();
      for (const [input, reply] of [
        [1, 2],
        [42, 7],
      ]) {
        expect(w.$status(outcome)).toBe(1);
        expect(w["$unbox.i32"](w.$at(w.$args(outcome), 0))).toBe(input);
        outcome = w.$resume(outcome, w["$box.i32"](reply));
      }
      expect(w.$status(outcome)).toBe(0);
      expect(w["$unbox.i32"](outcome)).toBe(7);

      // The low-level entry can receive a malformed receiver. Its argument
      // must still execute before witness resolution reports the error.
      const missing = w.compute(w["$box.i32"](40));
      expect(w.$status(missing)).toBe(1);
      const site = panic(
        w,
        () => w.$resume(missing, w["$box.i32"](2)),
        /Missing trait implementation/,
      );
      const { start, end } = artifact.sites[site]!.span;
      expect(source.slice(start, end)).toBe("value.compute(Wait::answer(1))");
    });

    it("keeps bounded integer ranges in Wasm while respecting a selected iter override", async () => {
      const build = async (source: string) => {
        const result = await compile({
          entryPath: "src/main.voyd",
          source,
          level,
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
      const native = await build(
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
      const exports = instantiate(native);
      expect(exports).not.toHaveProperty("$resume");
      expect(exports).not.toHaveProperty("$apply");
      expect(exports).not.toHaveProperty("$vec");
      expect(exports.sum!(-3, 1)).toBe(-6);
      const max = (1n << 63n) - 1n;
      expect(exports.count!(max - 1n, max)).toBe(2);
      expect(exports.count!(max, max - 1n)).toBe(0);

      const custom = await build(
        sum +
          `

impl Range<i32>
  fn iter(self) -> Iterator<i32>
    [42].iter()`,
      );
      expect(instantiate(custom).sum!(3, 7)).toBe(42);
    });
  });
}

// These tests build TypeScript IR directly.
for (const optimize of [false, true]) {
  describe(optimize ? "optimized" : "unoptimized", () => {
    it("stores native arguments in WasmGC collections without runtime imports", () => {
      const types = ["i32", "bool", "i64", "f32", "f64", "String"];
      const functions = types.map((type) =>
        fn("push_" + type, ["$place", type], {
          kind: "runtime",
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
      const w = instantiate(module);
      const place = w.$cell(w.$array(0, w.$vec(0)));
      const bytes = w.$bytes(4);
      new TextEncoder()
        .encode("Voyd")
        .forEach((b, i) => w.$storeByte(bytes, i, b));
      const text = w.$text(artifact.strings.indexOf("String"), bytes, 0, 4);
      const values = [-7, 1, (1n << 60n) + 1n, 0.5, 1.125, text];
      for (const [i, type] of types.entries())
        w["push_" + type](place, values[i]);
      const result = w.$read(place);
      expect(w.$size(result)).toBe(types.length);
      for (const [i, type] of types.entries()) {
        const item = w.$item(result, i);
        expect(artifact.strings[Number(w.$type(item))]).toBe(type);
        expect(type === "String" ? item : w["$unbox." + type](item)).toBe(
          values[i],
        );
      }
    });

    it("promotes a local cell while preserving effects inside a nested assignment", () => {
      const request = (name: string, arg: IR): IR => ({
        kind: "runtime",
        op: "perform",
        type: "i32",
        args: [arg],
        data: { name },
        span,
      });
      const body = block(
        declare(1, request("seed", get(0))),
        write(
          1,
          block(
            write(1, request("step", read(1))),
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
      const w = instantiate(module);
      expect(
        artifact.sites.filter((s) => ["read", "write", "cell"].includes(s.op)),
      ).toHaveLength(0);
      let outcome = w.local(39);
      for (const [name, input] of [
        ["seed", 39],
        ["step", 40],
      ] as const) {
        expect(w.$status(outcome)).toBe(1);
        expect(artifact.sites[Number(w.$site(outcome))]).toMatchObject({
          op: "perform",
          name,
          span,
          type: "i32",
          inputs: ["i32"],
        });
        const value = w["$unbox.i32"](w.$at(w.$args(outcome), 0));
        expect(value).toBe(input);
        outcome = w.$resume(outcome, w["$box.i32"](input + 1));
      }
      expect(w.$status(outcome)).toBe(0);
      expect(w["$unbox.i32"](outcome)).toBe(42);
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
      const { wasm, artifact } = emit(
        { functions: [caller, bump], types: {}, tests: [] },
        { optimize },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const w = instantiate(module);
      expect(w.caller!()).toBe(14);
      // Only the loaned slot has addressable storage.
      expect(artifact.sites.filter((s) => s.op === "cell")).toHaveLength(1);
      const place = w.$cell(w["$box.i32"](1));
      w.bump(place);
      expect(w["$unbox.i32"](w.$read(place))).toBe(2);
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
      const exports = instantiate(module);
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
      const namesOnWire = WebAssembly.Module.exports(module).map((x) => x.name);
      expect(namesOnWire).toContain("result");
      expect(namesOnWire).not.toContain(result.id);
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
      const locations = new SourceMap(map);
      // Helpers can contain identical i32.const bytes. Locate the mapped
      // occurrence and require a source mapping exactly at the opcode.
      const instructions = wasm.reduce<number[]>((offsets, byte, i) => {
        if (byte === 0x41 && wasm[i + 1] === 42) {
          const entry = locations.findEntry(0, i);
          if ("generatedColumn" in entry && entry.generatedColumn === i)
            offsets.push(i);
        }
        return offsets;
      }, []);
      expect(instructions.length).toBeGreaterThan(0);
      expect(locations.findEntry(0, instructions[0]!)).toMatchObject({
        originalSource: file,
        originalLine: 1,
        originalColumn: 2,
      });
    });

    it("hands each request to its own instance exactly once and preserves packed arguments", () => {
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
        {
          functions: [fn("performOp", [], binary("+", body, literal(1)))],
          tests: [],
          types: {},
        },
        { optimize, instrument: true },
      );
      const module = new WebAssembly.Module(Uint8Array.from(wasm));
      const [metadata] = WebAssembly.Module.customSections(module, ABI_SECTION);
      expect(JSON.parse(new TextDecoder().decode(metadata))).toEqual(artifact);

      const w = instantiate(module);
      const first = w.performOp();
      const second = w.performOp();
      expect(w["$metric.liveFrames"]()).toBe(2);
      expect(w.$status(first)).toBe(1);
      const pack = w.$args(first);
      expect(w.$len(pack)).toBe(4);
      expect(w["$unbox.i32"](w.$at(pack, 0))).toBe(-7);
      expect(decode(w, w.$at(pack, 1))).toBe("字");
      expect(w["$unbox.i64"](w.$at(pack, 2))).toBe(2n ** 60n + 3n);
      expect(w["$unbox.bool"](w.$at(pack, 3))).toBe(1);
      expect(artifact.sites[Number(w.$site(first))]).toEqual({
        op: "perform",
        span,
        inputs: args.map((arg) => arg.type),
        type: "i32",
      });
      const other = instantiate(module);
      const answer = w["$box.i32"](41);
      expect(() => other.$resume(first, answer)).toThrow(
        WebAssembly.RuntimeError,
      );
      for (const invalid of [null, w["$box.f64"](41), w["$box.bool"](1)]) {
        expect(() => w.$resume(second, invalid)).toThrow(
          WebAssembly.RuntimeError,
        );
        expect(w.$status(second)).toBe(1);
        expect(w["$metric.liveFrames"]()).toBe(2);
        expect(w.$panicSite()).toBe(-1);
      }
      const result = w.$resume(second, answer);
      expect(w.$status(result)).toBe(0);
      expect(w["$unbox.i32"](result)).toBe(42);
      expect(w["$metric.liveFrames"]()).toBe(1);
      w.$cancel(first);
      expect(w["$metric.liveFrames"]()).toBe(0);
      for (const used of [first, second]) {
        expect(w.$status(used)).toBe(2);
        expect(() => w.$args(used)).toThrow(WebAssembly.RuntimeError);
        expect(() => w.$resume(used, answer)).toThrow(WebAssembly.RuntimeError);
        expect(() => w.$cancel(used)).toThrow(WebAssembly.RuntimeError);
      }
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
      const exports = instantiate(module);
      const depths = () => [
        exports["$metric.liveFrames"](),
        exports["$metric.peakLiveFrames"](),
      ];
      expect(exports.tail!(1000, 42, 3)).toBe(42);
      expect(exports.run!(50)).toBeUndefined();
      expect(exports.check!(50)).toBe(1);
      expect(depths()).toEqual([0, 1]);
      expect(exports.ordinary!(17, 42, 3)).toBe(20);
      expect(depths()).toEqual([0, 18]);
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
      const w = instantiate(module);
      expect(w.guard(1)).toBe(42);
      panic(w, () => w.guard(0), /stop/);
      expect(w.guard(1)).toBe(42);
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
      const exports = instantiate(module);
      const guard = (run: () => unknown, message: RegExp) => {
        const site = panic(exports, run, message);
        expect(artifact.sites[site]!.span).toEqual(span);
      };
      const min = -(2n ** 63n);
      const max = -min - 1n;
      expect(exports.op0!(max, min)).toBe(-1n);
      expect(exports.op1!(min, min)).toBe(0n);
      expect(exports.op2!(min, 1n)).toBe(min);
      expect(exports.op3!(max, -1n)).toBe(-max);
      expect(exports.op4!(min, -1n)).toBe(0n);
      guard(() => exports.op0!(max, 1n), /overflow/);
      guard(() => exports.op1!(min, 1n), /overflow/);
      guard(() => exports.op2!(-1n, min), /overflow/);
      guard(() => exports.op2!(min, -1n), /overflow/);
      guard(() => exports.op2!(min, 3n), /overflow/);
      guard(() => exports.op3!(min, -1n), /overflow/);
      guard(() => exports.op4!(7n, 0n), /zero/);
    });
  });
}
