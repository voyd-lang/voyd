import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../../pipeline.js";
import type { Artifact } from "../../semantics/codegen-view/index.js";
import type { RuntimeExports } from "@voyd-lang/lib/wasm-exports.js";

const source = `use std::fixed_array::fns::all

object Product { price: i32 }

fn catalog(items: Array<Product>, calls: Ref<i32>) -> Array<Product>
  calls.update() do(~n):
    n = 10 * n + 1
  items

fn index(i: i32, calls: Ref<i32>) -> i32
  calls.update() do(~n):
    n = 10 * n + 2
  i

fn fallback(calls: Ref<i32>) -> Product
  calls.update() do(~n):
    n = 10 * n + 3
  Product { price: 7 }

pub fn lookup(i: i32) -> i32
  let calls = Ref(0)
  let items = [Product { price: 9 }]
  let product = catalog(items, calls).get(index(i, calls)) ?? fallback(calls)
  product.price * 1000 + calls.get()

pub fn read(items: Array<i32>, i: i32) -> i32
  match items[i]
    Some { value }: value
    None: -1

pub fn escape(items: Array<i32>, i: i32) -> Optional<i32>
  items.get(i)

pub fn traverse(items: Array<i32>) -> i32
  var values = items
  var sum = 0
  for item in values:
    values.push(item)
    if values.len() > 6:
      return -1
    if item == 2:
      continue
    sum += item
  sum * 10 + values.len()

impl Array<f32>
  fn iter(self) -> Iterator<f32>
    [42.0f32].to_fixed_array().iter()

pub fn custom() -> f32
  for n in [1.0f32]:
    return n
  0.0f32

trait Ask
  resume fn number(self, n: i32) -> i32

pub fn suspended(): Ask -> i32
  var sum = 0
  let items = [3, 7]
  for item in items:
    let value = items.get(Ask::number(item)) ?? Ask::number(5)
    sum += value
  sum

pub fn shift(items: Array<i32>) -> FixedArray<i32>
  var values = items
  values.push(7)
  values[0] = 8
  let stable = values[..].to_fixed_array()
  stable.copy<i32>({ from: stable, from_index: 0, to_index: 1, count: 3 })

pub fn merge(items: FixedArray<i32>, replacement: FixedArray<i32>) -> FixedArray<i32>
  items.copy<i32>({ from: replacement, from_index: 0, to_index: 1, count: 1 })

pub fn wide() -> i64
  var values = [7000000001i64, 7000000002i64]
  let first = values
  values[0] = -5000000000i64
  values.push(1i64)
  assert((values.pop() ?? 0i64) == 1i64)
  (first[0] ?? 0i64) + (values[0] ?? 0i64)

pub fn pop_value(items: Array<i32>) -> i32
  var stack = items
  let last = stack.pop() ?? -1
  last * 100 + stack.len() * 10 + items.len()

pub fn pop_empty() -> i32
  var stack = Array<i32>()
  stack.pop() ?? 17

pub fn pop_snapshot() -> i32
  var stack = [[3]]
  let before = stack
  var item = stack.pop() ?? panic("missing")
  item.push(4)
  let original = before[0] ?? panic("lost")
  stack.len() * 100 + item.len() * 10 + original.len()

pub fn pop_optional() -> Optional<i32>
  var stack = [4]
  stack.pop()

pub fn narrow(n: f32) -> f32
  var values = Array<f32>()
  values.push(n)
  values[0] ?? 0.0f32

pub fn double(n: f64) -> f64
  let values = [n]
  values[0] ?? 0.0

pub fn checked(index: i32) -> i32
  var values = [3]
  values[index] = 4
  values[0] ?? 0

pub fn byte(value: i32) -> i32
  var buffer = ByteBuffer()
  buffer.push(value)
  buffer.as_bytes().at(0)`;

type Exports = RuntimeExports & Record<string, (...args: unknown[]) => unknown>;

describe.each([false, true])("collection storage (optimize %s)", (optimize) => {
  let w: Exports;
  let artifact: Artifact;
  let wasmText: string;

  beforeAll(() => {
    const result = compile({
      source,
      entryPath: "src/collections.voyd",
      optimize,
      emitWasmText: true,
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    artifact = result.artifact;
    wasmText = result.wasmText!;
    w = new WebAssembly.Instance(
      new WebAssembly.Module(Uint8Array.from(result.wasm)),
    ).exports as Exports;
  });

  function input(type = artifact.strings.indexOf("Array<i32>")) {
    const items = w.$vec(3);
    for (const [i, n] of [1, 2, 3].entries())
      w.$put(items, i, w["$box.i32"](n));
    return w.$array(type, items);
  }

  it("fuses nonescaping reads only and keeps source, index and fallback evaluation ordered", () => {
    const fused = artifact.sites
      .filter((s) => s.op === "array_in_bounds")
      .map(({ span }) => source.slice(span.start, span.end));
    for (const expression of [
      "catalog(items, calls).get(index(i, calls))",
      "items[i]",
    ])
      expect(fused.includes(expression)).toBe(optimize);
    expect(w.lookup(0)).toBe(9012);
    expect(w.lookup(-1)).toBe(7123);
    expect(w.lookup(1)).toBe(7123);
    const values = input();
    expect(w.read(values, 1)).toBe(2);
    expect(w.read(values, -1)).toBe(-1);
    expect(artifact.strings[w.$type(w.escape(values, 1))]).toBe("Some<i32>");
    expect(artifact.strings[w.$type(w.escape(values, 3))]).toBe("None");
  });

  it("fuses a consumed pop and preserves shared, empty and escaping values", () => {
    expect(artifact.sites.some((s) => s.op === "array_take_last")).toBe(
      optimize,
    );
    expect(w.pop_value(input())).toBe(323);
    expect(w.pop_value(input(0))).toBe(323);
    expect(w.pop_empty()).toBe(17);
    expect(w.pop_snapshot()).toBe(21);
    expect(artifact.strings[w.$type(w.pop_optional())]).toBe("Some<i32>");
  });

  it("advances the snapshot before suspension and preserves a custom iterator", () => {
    const traversals = artifact.sites.filter(
      (s) =>
        s.op === "array_item" &&
        source.slice(s.span.start, s.span.end).startsWith("for "),
    );
    expect(traversals).toHaveLength(optimize ? 2 : 0);
    expect(w.custom()).toBe(42);
    let request = w.suspended();
    for (const [input, reply] of [
      [3, 1],
      [7, 2],
      [5, 11],
    ] as const) {
      expect(w.$status(request)).toBe(1);
      expect(w["$unbox.i32"](w.$at(w.$args(request), 0))).toBe(input);
      request = w.$resume(request, w["$box.i32"](reply));
    }
    expect(w.$status(request)).toBe(0);
    expect(w["$unbox.i32"](request)).toBe(18);
  });

  it("preserves snapshots and boxed host access through append, slice and overlap", () => {
    for (const width of ["Ints", "Longs", "Floats", "Doubles"])
      expect(wasmText.includes(`(array.new_fixed $${width} `), width).toBe(
        optimize,
      );
    const values = input();
    expect(w.traverse(values)).toBe(46);
    // The low-level ABI also accepts an untyped vector of boxed values.
    expect(w.traverse(input(0))).toBe(46);
    const shifted = w.shift(values);
    const unpack = (v: unknown) =>
      Array.from({ length: w.$size(v) }, (_, i) =>
        w["$unbox.i32"](w.$item(v, i)),
      );
    expect(unpack(shifted)).toEqual([8, 8, 2, 3]);
    expect(unpack(values)).toEqual([1, 2, 3]);
    expect(unpack(w.merge(shifted, input(0)))).toEqual([8, 1, 2, 3]);
    expect(unpack(w.merge(input(0), shifted))).toEqual([1, 8, 3]);
    expect(w.wide()).toBe(2000000001n);
    expect(w.narrow(0.1)).toBe(Math.fround(0.1));
    expect(w.double(-0)).toBe(-0);
  });

  it("retains source locations on failed array and byte writes", () => {
    for (const [run, line] of [
      [() => w.checked(1), "values[index]"],
      [() => w.byte(-1), "buffer.push(value)"],
    ] as const) {
      expect(run).toThrow(WebAssembly.RuntimeError);
      const { start, end } = artifact.sites[w.$panicSite()]!.span;
      expect(source.slice(start, end)).toBe(line);
      w.$resetPanic();
    }
    expect(w.checked(0)).toBe(4);
    expect(w.byte(255)).toBe(255);
  });
});
