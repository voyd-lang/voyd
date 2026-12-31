import { beforeAll, describe, expect, it } from "vitest";
import { compile, levels } from "./fixture.js";
import type { Artifact } from "@voyd-lang/lib/abi.js";

// Exercise both sides of the same private calling convention in one module.
// The initializer and public entry also need the ordinary, boxed constructor.
const source = `obj Pair { pub x: i32, pub y: i32 }

fn pair(x: i32, y: i32) -> Pair = Pair { x, y }
let origin = pair(3, 7)
let guarded = pair(42, 7 / 0)

obj Mixed { weight: f64, present: bool, count: i64 }
let seed = Mixed { present: true, count: 9007199254740993i64, weight: -0.0 }

fn increase(p: Mixed, n: i64) -> Mixed
  Mixed { weight: p.weight, count: p.count + n, present: p.present }

pub fn mixed(n: i64) -> f64
  let p = increase(seed, n)
  if p.present and p.count == 9007199254740995i64: p.weight else: 1.0

pub fn lazy(read: bool) -> i32
  let p = if read: guarded else: origin
  p.x

obj Fragment { text: String, index: i32, data: Bytes, part: StringSlice }

fn choose_part(p: Fragment, change: bool) -> Fragment
  if not change:
    return p
  Fragment { part: "🍐".as_slice(), data: p.text.to_bytes(), index: p.index + 1, text: "ok" }

pub fn fragment(change: bool) -> i32
  let p = Fragment { text: "one", index: 1, data: "abcd".to_bytes(), part: "x".as_slice() }
  let q = choose_part(p, change)
  q.text.byte_len() * 1000 + q.index * 100 + q.data.len() * 10 + q.part.byte_len()

fn rotate(p: Pair, n: i32) -> Pair
  if n == 0:
    return p
  rotate(Pair { y: p.x, x: p.y }, n - 1)

pub fn run(n: i32) -> i32
  var current = if n == 0: origin else: pair(n, 2)
  current = rotate(current, n)
  current.x - current.y

fn step(~state: i32, digit: i32) -> i32
  state = state * 10 + digit
  state

fn score(p: Pair, { extra: i32 = p.y }) -> i32 = p.x * 100 + extra

pub fn ordered() -> i32
  var state = 0
  score(Pair { y: step(~state, 3), x: step(~state, 4) })

pub fn compare(n: i32) -> i32
  var state = 0
  let equal = Pair { y: step(~state, 1), x: step(~state, 2) } ==
    Pair { x: step(~state, 3), y: step(~state, 4) / n }
  if equal: 0 else: state

pub fn replaced(change: bool) -> bool
  var a = pair(1, 2)
  a != (if change:
    a = pair(3, 4)
    a
  else:
    a)

pub fn matches(weight: f64) -> bool
  let value = Mixed { weight, present: true, count: 9007199254740993i64 }
  value == seed

pub fn same_bytes(same: bool) -> bool
  let text = if same: "🍐" else: "🍏"
  let a = Fragment {
    text: "word", index: 1, data: "123".to_bytes().slice(from: 1, len: 2),
    part: "x🍐y".slice(bytes: 1, len: 4)
  }
  let b = Fragment { index: 1, text: "word", data: "23".to_bytes(), part: text.as_slice() }
  a == b

pub fn trap(n: i32) -> i32
  let p = pair(42, 1 / n)
  p.x

pub fn escaped(n: i32) -> Pair = pair(n, 2)
pub fn observe(p: Pair) -> i32 = p.x + p.y

pub fn capture(n: i32) -> i32
  let p = pair(n, 1)
  let saved = () => p.x
  saved() + p.y

obj Count { value: i32 }
fn next_count(n: i32) -> i32 = n + 1

pub fn packed_call(n: i32) -> i32
  let values = [Count { value: n }]
  next_count(values.at(0).value)

trait Fetch
  resume fn read(self) -> i32

fn combine(p: Pair, n: i32) -> i32 = p.x + p.y + n

pub fn wait(n: i32): Fetch -> i32
  let p = Pair { x: n, y: 1 }
  combine(p, Fetch::read())`;

type Exports = Record<string, (...args: unknown[]) => unknown>;

describe.each(levels)("record scalar replacement (%s)", (level) => {
  const optimize = level !== "none";
  let module: WebAssembly.Module;
  let artifact: Artifact;
  let text: string;
  const instance = () => new WebAssembly.Instance(module).exports as Exports;

  beforeAll(async () => {
    const result = await compile({
      source,
      entryPath: "src/aggregates.voyd",
      level,
      emitWasmText: true,
    });
    module = result.module;
    artifact = result.artifact;
    text = result.wasmText!;
  });

  it("uses a private multivalue result and stages fields before replacing recursive parameters", () => {
    const header = text.split("\n").find((line) => line.includes("::rotate "));
    expect(header).toBeDefined();
    expect(header!.includes("(result i32 i32)")).toBe(optimize);
    const w = instance();
    expect(w.run(0)).toBe(-4);
    expect(w.run(100_001)).toBe(-99_999);
    // The caller runs both flow passes. The scalar callee has no
    // aggregate slots, but its argument still needs a destination.
    expect(w.packed_call(41)).toBe(42);
    const mixed = text
      .split("\n")
      .find((line) => line.includes("::choose_part "));
    expect(mixed).toBeDefined();
    expect(mixed!.includes("(result eqref i32 eqref eqref)")).toBe(optimize);
    expect(w.fragment(0)).toBe(3141);
    expect(w.fragment(1)).toBe(2234);
  });

  it("preserves mixed scalar widths, signed zero and guarded initialization", () => {
    const w = instance();
    expect(w.mixed(2n)).toBe(-0);
    expect(w.mixed(1n)).toBe(1);
    expect(w.lazy(0)).toBe(3);
    expect(() => w.lazy(1)).toThrow(WebAssembly.RuntimeError);
    const { span } = artifact.sites[Number(w.$panicSite())]!;
    expect(source.slice(span.start, span.end)).toBe("7 / 0");
  });

  it("retains initializer order and defaults, including traps in unread fields", () => {
    const w = instance();
    expect(w.ordered()).toBe(3403);
    expect(w.trap(1)).toBe(42);
    expect(() => w.trap(0)).toThrow(WebAssembly.RuntimeError);
    const { span } = artifact.sites[Number(w.$panicSite())]!;
    expect(source.slice(span.start, span.end)).toBe("1 / n");
  });

  it("evaluates both records before comparing their declared fields", () => {
    const w = instance();
    expect(w.compare(1)).toBe(1234);
    expect(() => w.compare(0)).toThrow(WebAssembly.RuntimeError);
    expect(w.replaced(0)).toBe(0);
    expect(w.replaced(1)).toBe(1);
    expect(w.matches(0)).toBe(1);
    expect(w.matches(NaN)).toBe(0);
    expect(w.same_bytes(1)).toBe(1);
    expect(w.same_bytes(0)).toBe(0);
    const body = text
      .split("\n (func ")
      .find((fn) => fn.includes("::compare "));
    expect(body).toBeDefined();
    expect(body!.includes("call $op.equal")).toBe(!optimize);
  });

  it("keeps records boxed across exports, captures and a suspended argument", () => {
    const w = instance();
    const p = w.escaped(40);
    expect(artifact.strings[Number(w.$type(p))]).toBe(
      artifact.exports.escaped!.result,
    );
    expect(w.observe(p)).toBe(42);
    expect(w.capture(41)).toBe(42);
    const pending = w.wait(39);
    expect(w.$status(pending)).toBe(1);
    const result = w.$resume(pending, w["$box.i32"](2));
    expect(w["$unbox.i32"](result)).toBe(42);
  });
});
