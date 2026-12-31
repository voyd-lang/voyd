import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import binaryen from "binaryen";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import { beforeAll, describe, expect, it } from "vitest";
import { ABI_SECTION, type Artifact } from "@voyd-lang/lib/abi.js";
import {
  inlineSourceMap,
  WasmReader,
  wasmSections,
} from "@voyd-lang/lib/wasm-sections.js";
import {
  runtimeExports,
  unsignedExports,
} from "@voyd-lang/lib/wasm-exports.js";
import { compile, levels } from "./fixture.js";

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
            source: `pub fn text() -> String = "${text}"
pub fn items() -> Array<String> = ["one", "🍐"]
pub fn counts() -> Array<i32> = [3, 5, 7]
pub fn dynamic(n: i32) -> Array<i32> = [n, 5, 7]
pub fn change(n: i32) -> i32
  var values = counts()
  let before = values
  values[0] = n
  values.push(8)
  before.at(0) * 100 + counts().at(0) * 10 + values.at(0)
pub fn change_text() -> String
  var values = items()
  values[1] = "changed"
  items().at(1)`,
          });
          expect(result.wasmText).toContain("(array.new_data $" + array + " ");
          const w = instantiate(result.module);
          const items = w.items();
          const counts = w.counts();
          for (const n of [2, 8]) {
            expect(w.change(n)).toBe(330 + n);
            expect(decode(w, w.change_text())).toBe("🍐");
            expect(w.items()).toBe(items);
            expect(w.counts()).toBe(counts);
            expect(w.dynamic(n)).not.toBe(w.dynamic(n));
          }
          expect(decode(w, w.$item(items, 0))).toBe("one");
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
        expect(result.wasmText).not.toContain("(start ");
        const w = instantiate(result.module);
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
        emitWasmText: level === "voyd",
        source: `obj Pair { x: i32, y: i32 }
pub fn rotate(n: i32) -> i32
  var p = Pair { x: 1, y: 2 }
  for i in 0..<n:
    p = Pair { x: p.y, y: p.x + i }
  p.x * 10 + p.y

let offset = 1
let state = Ref(40)
pub fn next() -> i32
  state.update() do(~v):
    v += 1
  state.get()

fn apply(f: fn(i32) -> i32) -> i32 = f(39)
pub fn main() -> i32
  let cell = Ref(apply((n: i32) => n + offset))
  cell.update() do(~v):
    v += 2
  cell.get()`,
      });
      const { artifact, module } = result;
      const w = instantiate(module);
      expect(artifact.exports.main?.suspending).toBeUndefined();
      for (const id of Object.keys(artifact.functions))
        expect(Object.hasOwn(w, id)).toBe(false);
      expect(w).not.toHaveProperty("$resume");
      expect(w).not.toHaveProperty("$recordField");
      expect(w.main()).toBe(42);
      expect(w.main()).toBe(42);
      expect(w.next()).toBe(41);
      expect(w.next()).toBe(42);
      expect(instantiate(module).next()).toBe(41);
      if (level === "voyd") {
        expect(result.wasmText).toContain("(call $constant.read");
        expect(result.wasmText).not.toContain("(call $op.constant");
      }
      expect(w.rotate(1)).toBe(21);
      expect(w.rotate(2)).toBe(13);
    });

    it("exposes record projection for an effect even with a void entry", async () => {
      const { module, artifact } = await compile({
        entryPath: "src/main.voyd",
        level,
        source: `obj Frame { id: i32 }
@effect(id: "test.display")
trait Display
  @operation(id: "test.display.present")
  fn present(self, frame: Frame) -> void

pub fn main(): Display -> void
  Display::present(Frame { id: 42 })`,
      });
      const w = instantiate(module);
      const frame = w.$at(w.$args(w.main()), 0);
      const id = w.$recordField(frame, artifact.strings.indexOf("id"));
      expect(w["$unbox.i32"](id)).toBe(42);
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
      const { artifact, module } = result;
      const w = instantiate(module);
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
      const codes = Array.from({ length: 64 }, (_, i) => `Code${i}`);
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
    if self == 0: 42 else: go(self - 1)
fn go(value: Hop) -> i32 = value.next()
pub fn tail(n: i32) -> i32 = go(n)

trait Code
  fn digit(self) -> i32
${codes
  .map(
    (name, i) => `obj ${name} {}
impl Code for ${name}
  fn digit(self) -> i32 = ${i}`,
  )
  .join("\n")}
pub fn digit(value: Code) -> i32 = value.digit()
pub fn other() -> Score = 1.0
pub fn digits() -> i32
  let values: Array<Code> = [${codes.map((name) => name + " {}").join(", ")}]
  var sum = 0
  for value in values:
    sum += digit(value)
  sum`;
      const result = await compile({
        entryPath: "src/main.voyd",
        source,
        level,
      });
      const { artifact, module } = result;
      const w = instantiate(module);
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
      // A dense row and the smaller pair rows above share one reader.
      // Reflection still lists every name. A token outside the row
      // must miss, even when the argument is a valid, unrelated trait.
      const wide = artifact.sites.find(
        (site) =>
          site.op === "dispatch" &&
          source.slice(site.span.start, site.span.end) === "value.digit()",
      )!;
      expect(Object.keys(wide.targets!)).toHaveLength(codes.length);
      expect(w.digits()).toBe((codes.length * (codes.length - 1)) / 2);
      const foreign = w.other();
      const error = panic(
        w,
        () => w.digit(foreign),
        /Missing trait implementation/,
      );
      expect(artifact.sites[error]).toEqual(wide);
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
        return result.module;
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

const rawSource = readFileSync(new URL("./abi.voyd", import.meta.url), "utf8");

describe.each(levels)("raw ABI (%s)", (level) => {
  let module: WebAssembly.Module;
  let artifact: Artifact;
  let wasm: Uint8Array;
  let wasmText: string;
  beforeAll(async () => {
    const result = await compile({
      source: rawSource,
      entryPath: "src/abi.voyd",
      instrument: true,
      emitWasmText: level === "voyd",
      level,
    });
    ({ module, artifact, wasm } = result);
    wasmText = result.wasmText ?? "";
  });

  it("keeps host arrays usable without linking unused scalar unpackers", () => {
    const w = instantiate(module);
    const items = w.$vec(1);
    const value = w.first();
    w.$put(items, 0, value);
    const array = w.$array(0, items);
    expect(w.$item(array, 0)).toBe(value);
    if (level === "voyd") expect(wasmText).not.toContain("$slots.unpack.");
  });

  it("stores native arguments in typed WasmGC collections without runtime imports", async () => {
    const types = ["i32", "bool", "i64", "f32", "f64", "String", "u32", "u64"];
    const result = await compile({
      level,
      entryPath: "src/push.voyd",
      source: types
        .map(
          (type) =>
            `pub fn push_${type}(v: ${type}) -> Array<${type}>\n  var values = Array<${type}>()\n  values.push(v)\n  values`,
        )
        .join("\n"),
    });
    const w = instantiate(result.module);
    const bytes = w.$bytes(4);
    new TextEncoder()
      .encode("Voyd")
      .forEach((b, i) => w.$storeByte(bytes, i, b));
    const tokens = result.artifact.strings;
    const text = w.$text(tokens.indexOf("String"), bytes, 0, 4);
    const values = [-7, 1, (1n << 60n) + 1n, 0.5, 1.125, text, -1, -1n];
    for (const [i, type] of types.entries()) {
      const array = w["push_" + type](values[i]);
      expect(w.$size(array)).toBe(1);
      const item = w.$item(array, 0);
      expect(tokens[Number(w.$type(item))]).toBe(type);
      const lane = type.replace(/^u/, "i");
      expect(type === "String" ? item : w["$unbox." + lane](item)).toBe(
        values[i],
      );
    }
  });

  it("preserves effects inside a promoted local's assignment", () => {
    const w = instantiate(module);
    let outcome = w.local(39);
    for (const [name, input] of [
      ["seed", 39],
      ["step", 40],
    ] as const) {
      expect(w.$status(outcome)).toBe(1);
      const site = artifact.sites[Number(w.$site(outcome))]!;
      expect(site).toMatchObject({
        op: "perform",
        operation: { id: "test.input." + name, effect: "test.input" },
        type: "i32",
        inputs: ["i32"],
      });
      expect(rawSource.slice(site.span.start, site.span.end)).toMatch(
        new RegExp("Input::" + name),
      );
      expect(w["$unbox.i32"](w.$at(w.$args(outcome), 0))).toBe(input);
      outcome = w.$resume(outcome, w["$box.i32"](input + 1));
    }
    expect(w.$status(outcome)).toBe(0);
    expect(w["$unbox.i32"](outcome)).toBe(42);
  });

  it("keeps the address of a loaned slot while promoting the other local", () => {
    const w = instantiate(module);
    expect(w.caller()).toBe(14);
    if (level === "voyd") {
      const body = wasmText
        .split("\n (func ")
        .find((f) => f.split("\n", 1)[0]!.includes("::caller "));
      expect(body?.match(/\(call \$cell\.i32\b/g)).toHaveLength(1);
    }
  });

  it("executes floating-point operations without crossing the host boundary", async () => {
    const operations = [
      ["abs", -2.5, 2.5],
      ["sqrt", 2, Math.SQRT2],
      ["ceil", 2.5, 3],
      ["floor", -2.5, -3],
      ["trunc", -2.5, -2],
      ["round_ties_even", 3.5, 4],
    ] as const;
    const widths = ["f32", "f64"];
    const functions = widths.flatMap((type) => [
      ...operations.map(
        ([op]) =>
          `pub fn ${type}_${op}(n: ${type}) -> ${type} = math::${op}(n)`,
      ),
      ...["min", "max"].map(
        (op) =>
          `pub fn ${type}_${op}(a: ${type}, b: ${type}) -> ${type} = math::${op}(a, b)`,
      ),
    ]);
    const result = await compile({
      entryPath: "src/float.voyd",
      level,
      source: ["use std::math", ...functions].join("\n"),
    });
    const w = instantiate(result.module);
    expect(result.artifact.sites).toEqual([]);
    if (level !== "release") {
      // Before Binaryen runs, the linker must already use one type index
      // per signature. This fixture has no imported functions.
      const sections = wasmSections(result.wasm);
      const functions = new WasmReader(
        sections.find((s) => s.id === 3)!.payload,
      );
      const types = Array.from({ length: functions.u32() }, () =>
        functions.u32(),
      );
      const entries = new WasmReader(sections.find((s) => s.id === 7)!.payload);
      const signatures = new Map<string, number>();
      for (let i = entries.u32(); i > 0; i--) {
        const name = entries.string();
        const kind = entries.u32();
        const index = entries.u32();
        if (kind === 0) signatures.set(name, types[index]!);
      }
      for (const type of widths) {
        const unary = signatures.get(type + "_abs");
        const binary = signatures.get(type + "_min");
        expect(unary).toBeDefined();
        expect(binary).toBeDefined();
        expect(unary).not.toBe(binary);
        for (const [op] of operations)
          expect(signatures.get(type + "_" + op)).toBe(unary);
        expect(signatures.get(type + "_max")).toBe(binary);
      }
      expect(signatures.get("f32_abs")).not.toBe(signatures.get("f64_abs"));
    }
    for (const [op, input, expected] of operations) {
      expect(w["f32_" + op](input)).toBe(Math.fround(expected));
      expect(w["f64_" + op](input)).toBe(expected);
    }
    for (const type of widths) {
      expect(w[type + "_min"](-0, 0)).toBe(-0);
      expect(w[type + "_max"](0, -0)).toBe(0);
    }
  });

  it("maps scalar leaf instructions to UTF-16 locations without embedding source", async () => {
    const entryPath = 'src/pi-"λ".voyd';
    const source =
      "pub fn result() -> i32\r\n  42\r\npub fn echo(n: i32) -> i32 = n";
    const result = await compile({ level, source, entryPath });
    const { module, wasm } = result;
    const [names] = WebAssembly.Module.customSections(module, "name");
    expect(new TextDecoder().decode(names)).toContain("::result");
    const publicNames = WebAssembly.Module.exports(module).map((x) => x.name);
    expect(publicNames).toContain("result");
    for (const internal of Object.keys(result.artifact.functions))
      expect(publicNames).not.toContain(internal);
    const [section] = WebAssembly.Module.customSections(
      module,
      "sourceMappingURL",
    );
    const map = JSON.parse(inlineSourceMap(new Uint8Array(section!)));
    expect(map.sourcesContent).toBeUndefined();
    const locations = new SourceMap(map);
    // Identical instructions can occur in the runtime. Require a mapping
    // at the instruction's first byte, not one inherited from a prior call.
    const mapped: unknown[] = [];
    for (let i = 0; i < wasm.length; i++) {
      if (wasm[i] !== 0x41 && wasm[i] !== 0x20) continue;
      const entry = locations.findEntry(0, i);
      if ("generatedColumn" in entry && entry.generatedColumn === i)
        mapped.push({ opcode: wasm[i], argument: wasm[i + 1], ...entry });
    }
    expect(mapped).toContainEqual(
      expect.objectContaining({
        opcode: 0x41,
        argument: 42,
        originalSource: "/" + entryPath,
        originalLine: 1,
        originalColumn: 2,
      }),
    );
    expect(mapped).toContainEqual(
      expect.objectContaining({
        opcode: 0x20,
        argument: 0,
        originalSource: "/" + entryPath,
        originalLine: 2,
        originalColumn: source.split("\n")[2]!.lastIndexOf("n"),
      }),
    );
  });
  it("hands each request to its own instance exactly once and preserves packed arguments", () => {
    const [metadata] = WebAssembly.Module.customSections(module, ABI_SECTION);
    expect(JSON.parse(new TextDecoder().decode(metadata))).toEqual(artifact);

    const w = instantiate(module);
    const first = w.perform_op();
    const second = w.perform_op();
    expect(w["$metric.liveFrames"]()).toBe(2);
    expect(w.$status(first)).toBe(1);
    const pack = w.$args(first);
    expect(w.$len(pack)).toBe(4);
    expect(w["$unbox.i32"](w.$at(pack, 0))).toBe(-7);
    expect(decode(w, w.$at(pack, 1))).toBe("字");
    expect(w["$unbox.i64"](w.$at(pack, 2))).toBe(2n ** 60n + 3n);
    expect(w["$unbox.bool"](w.$at(pack, 3))).toBe(1);
    expect(artifact.sites[Number(w.$site(first))]).toMatchObject({
      op: "perform",
      operation: { id: "test.input.ask", mode: "resume" },
      inputs: ["i32", "String", "i64", "bool"],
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
    const exports = instantiate(module);
    const depths = () => [
      exports["$metric.liveFrames"](),
      exports["$metric.peakLiveFrames"](),
    ];
    expect(exports.rotate(1000, 42, 3)).toBe(42);
    expect(exports.run!(50)).toBeUndefined();
    expect(exports.check!(50)).toBe(1);
    expect(depths()).toEqual([0, 1]);
    expect(exports.ordinary!(17, 42, 3)).toBe(20);
    expect(depths()).toEqual([0, 18]);
  });

  it("lowers a never-returning call inside a value-producing branch", () => {
    const w = instantiate(module);
    expect(w.guard(1)).toBe(42);
    panic(w, () => w.guard(0), /stop/);
    expect(w.guard(1)).toBe(42);
  });

  it("classifies signed i64 guard failures at the operation's source span", () => {
    const w = instantiate(module);
    const guard = (run: () => unknown, op: string, message = /overflow/) => {
      const site = panic(w, run, message);
      const span = artifact.sites[site]!.span;
      expect(rawSource.slice(span.start, span.end)).toBe("a " + op + " b");
    };
    const min = -(2n ** 63n);
    const max = -min - 1n;
    expect(w.add(max, min)).toBe(-1n);
    expect(w.subtract(min, min)).toBe(0n);
    expect(w.multiply(min, 1n)).toBe(min);
    expect(w.divide(max, -1n)).toBe(-max);
    expect(w.remainder(min, -1n)).toBe(0n);
    guard(() => w.add(max, 1n), "+");
    guard(() => w.subtract(min, 1n), "-");
    guard(() => w.multiply(-1n, min), "*");
    guard(() => w.multiply(min, -1n), "*");
    guard(() => w.multiply(min, 3n), "*");
    guard(() => w.divide(min, -1n), "/");
    guard(() => w.remainder(7n, 0n), "%", /zero/);
  });

  if (level === "none") {
    it("re-reads nested witnesses when a field lens outlives receiver replacement", () => {
      // Source loans forbid overlapping writes. Expose the internal helpers
      // only in this disposable copy, before post-link removes unused code.
      const mod = binaryen.readBinary(wasm);
      try {
        mod.setFeatures(VOYD_BINARYEN_FEATURES);
        for (const [name, signature] of Object.entries({
          ...runtimeExports,
          ...unsignedExports,
        })) {
          const fn = binaryen.getFunctionInfo(mod.getFunction(name.slice(1)));
          const types = signature.map((type) =>
            type === "void" ? binaryen.none : binaryen[type],
          );
          expect(binaryen.expandType(fn.params), name).toEqual(
            types.slice(0, -1),
          );
          expect(fn.results, name).toBe(types.at(-1));
        }
        for (const name of ["data", "trait.value", "fieldLens", "field"])
          mod.addFunctionExport(name, name);
        const w = instantiate(
          new WebAssembly.Module(Uint8Array.from(mod.emitBinary())),
        );
        const read = w["$unbox.i32"];
        const value = artifact.strings.indexOf("value");
        const root = w.$cell(w.first());
        const held = w.fieldLens(root, value);
        const replacement = w.wrap(w.other());
        w.$write(root, w.$copy(replacement));
        w.$write(held, w["$box.i32"](5));
        const witness = (item: unknown) =>
          artifact.strings[Number(read(w.$at(w.data(item), 0)))];
        const updated = w.$read(root);
        expect(witness(updated)).toBe("src::abi::Base");
        expect(witness(w["trait.value"](updated))).toBe("src::abi::B");
        expect(read(w.$read(held))).toBe(5);
        expect(
          read(w.field(updated, artifact.strings.indexOf("witness"))),
        ).toBe(4);
        expect(read(w.field(replacement, value))).toBe(3);
      } finally {
        mod.dispose();
      }
    });
  }
});
