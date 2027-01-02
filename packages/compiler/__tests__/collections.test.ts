import { beforeAll, describe, expect, it } from "vitest";
import { compile, levels } from "./fixture.js";
import type { Artifact } from "@voyd-lang/lib/abi.js";
import type { RuntimeExports } from "@voyd-lang/lib/wasm-exports.js";

const source = `use std::number::shift_left
use std::deque::Deque
use std::fixed_array::FixedArray

obj Product { price: i32 }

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

pub fn combined(key: i32) -> i32
  var prices = Dict<i32, i32>()
  prices[0] = 40
  let extras = [2].to_fixed_array()
  let price = match prices[key]
    None: 10
    Some { value }: value
  price + (extras[key] ?? 3)

pub fn lookup_keys() -> i32
  var ids = Set<i32>()
  var labels = Dict<String, i32>()
  var offsets = Set<i64>()
  var words = Dict<u64, i32>()
  var slots = Set<u32>()
  assert(not ids.contains(0) and not labels.contains("é"))
  var text = "é"
  for i in 0..<64:
    ids.insert(-i)
    labels[text] = i
    offsets.insert(shift_left(to_i64(i), 32) + to_i64(i))
    words[0xffffffffffffffffu64 - to_u64(to_u32(i))] = i
    slots.insert(0xffffffffu32 - to_u32(i))
    text = text + "."
  let old = ids
  let snapshot = offsets
  var key = "é"
  var sum = 0
  for i in 0..<64:
    assert(ids.contains(-i))
    ids.remove(-i)
    assert(not ids.contains(-i) and old.contains(-i))
    let range = shift_left(to_i64(i), 32) + to_i64(i)
    assert(offsets.contains(range) and offsets.remove(range))
    assert(not offsets.contains(range) and snapshot.contains(range))
    let word = 0xffffffffffffffffu64 - to_u64(to_u32(i))
    assert((words[word] ?? -1) == i and slots.contains(0xffffffffu32 - to_u32(i)))
    words.remove(word)
    assert(not words.contains(word))
    sum += labels[key] ?? -1
    labels.remove(key)
    assert(not labels.contains(key))
    key = key + "."
  sum

pub fn row_keys(input: Array<i32>) -> i32
  let row = [1, 2, 3]
  let other = [1, 2, -3]
  let rows = Dict<Array<i32>, i32>().set(row, 10).set(other, 20)
  let nested = Dict<Array<Array<i32>>, i32>().set([other, input], 12)
  assert(row == input and row != other)
  assert(not nested.contains([row, other]))
  (rows[input] ?? 0) + (rows[other] ?? 0) + (nested[[other, row]] ?? 0)

pub fn float_keys(input: Array<f64>) -> i32
  let nan = 0.0 / 0.0
  let row = [-0.0, nan, 4.0]
  let other = [0.0, -nan, 4.0]
  assert(row != row and row != other and row != input)
  assert([0.0f32] == [-0.0f32])
  let rows = Dict<Array<f64>, i32>().set(row, 7).set(other, 30)
  let nested = Dict<Array<Array<f64>>, i32>().set([input, other], 12)
  assert(rows.len() == 1 and not rows.contains([0.0, 0.0, 4.0]))
  (rows[input] ?? 0) + (nested[[row, input]] ?? 0)

pub fn text_keys() -> bool
  let a = ["x🍐y".slice(bytes: 1, len: 4), "z".as_slice()]
  let b = ["🍐".as_slice(), "z".as_slice()]
  let rows = Dict<Array<StringSlice>, i32>().set(a, 42)
  var left = Deque<String>()
  left.push_front("b")
  left.push_front("a")
  var right = Deque<String>()
  right.push_back("a")
  right.push_back("b")
  a == b and (rows[b] ?? 0) == 42 and left == right and right == left

pub fn escape(items: Array<i32>, i: i32) -> Optional<i32>
  items.get(i)

fn resize(~values: Array<i32>) -> i32
  values.clear()
  1

pub fn ranges() -> i32
  var clean = [1, 2, 3]
  var dirty = [1, 2, 3]
  let suffix = clean[1..]
  let previous = dirty[resize(~dirty)..]
  let rest = clean.split_off(at: 1)
  assert(previous == suffix and previous == rest)
  clean.len() * 10 + dirty.len()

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
  stable.copy_range(from: stable, from_index: 0, to_index: 1, count: 3)

pub fn merge(items: FixedArray<i32>, replacement: FixedArray<i32>) -> FixedArray<i32>
  items.copy_range(from: replacement, from_index: 0, to_index: 1, count: 1)

pub fn append_products() -> i32
  var items = Array<Product>()
  items.push(Product { price: 1 })
  let saved = items
  for i in 2..=17:
    items.push(Product { price: i })
  assert(saved.len() == 1 and items.len() == 17)
  let first = saved[0] ?? panic("lost snapshot")
  let last = items[16] ?? panic("lost append")
  first.price * 100 + last.price

fn price(item: Product) -> i32 = item.price

obj Limit { value: u32 }
obj Marker { flag: bool }

pub fn limits() -> i32
  var words = [Limit { value: 1u32 }]
  let saved = words
  words.push(Limit { value: 4294967295u32 })
  var flags = Array<Marker>(capacity: 1)
  flags.push(Marker { flag: words.at(1).value > saved.at(0).value })
  if flags.at(0).flag: 42 else: 0

fn products(n: i32) -> Array<Product>
  var items = Array<Product>(capacity: n)
  for i in 0..n:
    items.push(Product { price: i })
  items

pub fn prices(n: i32) -> i32
  var items = products(n)
  let before = items
  items[0] = Product { price: 10 }
  var result = before.at(0).price
  for item in items:
    result += price(item)
  result

pub fn exported_item() -> Product
  let values = [Product { price: 2 }]
  values.at(0)

pub fn exported_array() -> Array<Product>
  var values = [Product { price: 7 }]
  let previous = values
  values.push(Product { price: 8 })
  previous

obj Cell<T> { value: T }

pub fn generic_cell(n: f64) -> f64
  var values = [Cell<f64> { value: 1.0 }]
  values[0] = Cell<f64> { value: n }
  values.at(0).value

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

pub fn conditional(reuse: bool) -> i32
  var original = if reuse: [40] else: Array<i32>(capacity: 2)
  if original.is_empty():
    original.push(40)
  var selected = if reuse: original else: [1]
  selected[0] = 2
  var reversed = if reuse: [3] else: original
  reversed[0] = 4
  original.at(0) + selected.at(0) + reversed.at(0)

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

pub fn checked_read(index: i32) -> i32
  let values = [3]
  values.at(index)

pub fn checked_product(index: i32) -> i32
  let products = [Product { price: 42 }]
  products.at(index).price

obj Words { values: Array<u32> }

pub fn boxed_values(n: i32) -> Array<u32>
  var words = Array<u32>(capacity: n)
  words.push(1u32)
  let previous = words
  words[0] = 2u32
  assert(previous.at(0) == 1u32)
  var box = Words { values: words }
  box.values[0] = 4294967295u32
  assert(words.at(0) == 2u32)
  box.values

pub fn wide_words(items: Array<u64>) -> Array<u64>
  let expected = [0u64, 0xffffffffffffffffu64]
  var entries = Dict<Array<u64>, i32>()
  entries[items] = 42
  assert((entries[expected] ?? 0) == 42)
  var changed = items
  changed[0] = 0x8000000000000000u64
  changed.push(7u64)
  assert(items == expected and (changed.pop() ?? 0u64) == 7u64)
  let fixed = changed.to_fixed_array()
  assert((fixed[0] ?? 0u64) > 0x7fffffffffffffffu64)
  var result = Array<u64>(capacity: 1)
  result.extend(changed)
  result.extend(items)
  result

obj Flags { values: Array<bool> }

pub fn flags(items: Array<bool>) -> Array<bool>
  var flags = Flags { values: Array<bool>(capacity: 1) }
  flags.values.push(false)
  let saved = flags
  flags.values[0] = true
  assert(flags.values.at(0) and not saved.values.at(0))
  flags.values.extend(items)
  var bits = items
  bits[0] = true
  bits.push(false)
  assert(not (bits.pop() ?? true) and bits.at(0) and not items.at(0))
  let row = [true, false].to_fixed_array()
  assert((row[0] ?? false) and not (row[1] ?? true))
  flags.values

obj Row { values: Array<i32> }
obj Grid { rows: Array<Row> }

pub fn indexed(items: Array<i32>) -> i32
  let row = Row { values: items }
  var total = 0
  for i in 0..<items.len():
    total += items.at(i)
  for j in 1..<row.values.len():
    total += row.values.at(j)
  var pos = 1
  while pos < row.values.len():
    total += row.values.at(pos)
    pos += 1
  total

fn advance_past(~index: i32, size: i32) -> void
  index = size

pub fn unproven(mode: i32) -> i32
  let full = Row { values: [1, 2] }
  let short = Row { values: [3] }
  var shrinking = [4, 5]
  if mode == 0:
    for i in 0..=full.values.len():
      full.values.at(i)
  if mode == 1:
    for j in 0..<full.values.len():
      short.values.at(j)
  if mode == 2:
    for k in 0..<shrinking.len():
      shrinking.clear()
      shrinking.at(k)
  if mode == 3:
    for x in -1..<full.values.len():
      full.values.at(x)
  if mode == 5:
    var a = 0
    while a < shrinking.len():
      shrinking = []
      shrinking.at(a)
      a += 1
  if mode == 6:
    var b = 0
    while b < full.values.len():
      if mode == 6:
        b = -1
      full.values.at(b)
      b += 1
  if mode == 7:
    var c = 0
    while c < full.values.len():
      advance_past(~c, 2)
      full.values.at(c)
      c += 1
  if mode == 8:
    var d = -1
    while d < full.values.len():
      full.values.at(d)
      d += 1
  for pos in 0..<full.values.len():
    full.values.at(pos + 1)
  0

fn replace_row(~row: Row) -> i32
  row = Row { values: [4, 5] }
  9

pub fn write_fields(index: i32) -> i32
  var row = Row { values: [1, 2] }
  let before = row
  row.values[index] = 3
  assert(before.values.at(0) == 1 and row.values.at(0) == 3)
  row.values[1] = replace_row(~row)
  assert(row.values.at(0) == 4 and row.values.at(1) == 9)
  var grid = Grid { rows: [before] }
  let saved = grid
  grid.rows[0] = row
  var rows = grid.rows
  rows[0] = before
  assert(rows.at(0).values.at(0) == 1)
  row.values[0] = 7
  saved.rows.at(0).values.at(0) * 100 + grid.rows.at(0).values.at(0) * 10 + row.values.at(0)

pub fn grow_wrapped(n: i32) -> i32
  var row = Row { values: [n] }
  var queue = Deque<i32>()
  for i in 1..17:
    row.values.push(n + i)
    if i < 5:
      queue.push_front(5 - i)
    else:
      queue.push_back(i)
  let saved = row
  let previous = queue
  row.values.extend(row.values)
  queue.push_front(0)
  row.values[0] = 0
  for i in 0..17:
    assert((queue.pop_front() ?? -1) == i)
  assert(queue.is_empty() and previous.len() == 16)
  assert((previous.front() ?? -1) == 1 and (previous.back() ?? -1) == 16)
  assert(row.values.len() == 34 and row.values.at(17) == n)
  assert(saved.values.len() == 17 and saved.values.at(16) == n + 16)
  saved.values.at(0) + row.values.at(33)

pub fn appended_rows() -> i32
  var source = Row { values: [1, 2] }
  var rows = Array<Row>(capacity: 4)
  rows.push(Row { values: source.values })
  rows.push(rows.at(0))
  var grid = Grid { rows: [] }
  grid.rows.push(if source.values.len() == 2: rows.at(1) else: Row { values: [0] })
  source.values[0] = 4
  rows.update(0) do(~row):
    row.values[0] = 5
  grid.rows.update(0) do(~row):
    row.values[0] = 6
  source.values.at(0) * 1000 + rows.at(0).values.at(0) * 100 +
    rows.at(1).values.at(0) * 10 + grid.rows.at(0).values.at(0)

pub fn row_size(rows: Array<Row>, index: i32) -> i32
  rows.at(index).values.len()

pub fn borrowed_row(index: i32) -> i32
  row_size([Row { values: [1, 2] }], index)

pub fn checked_row() -> i32
  var rows = [Row { values: [1] }]
  rows.update(0) do(~row):
    row.values.push(2)
  let saved = rows.at(0)
  rows.update(0) do(~row):
    row.values.push(3)
  saved.values.len() * 10 + rows.at(0).values.len()

pub fn checked_insert(index: i32) -> i32
  var values = [3]
  values.insert(4, at: index)
  values.len()

pub fn checked_truncate(n: i32) -> i32
  var values = [3]
  values.truncate(to: n)
  values.len()

pub fn byte(value: i32) -> i32
  var buffer = ByteBuffer()
  buffer.push(value)
  buffer.as_bytes().at(0)`;

type Exports = RuntimeExports & Record<string, (...args: unknown[]) => unknown>;

describe.each(levels)("collection storage (%s)", (level) => {
  const optimize = level !== "none";
  let w: Exports;
  let artifact: Artifact;
  let wasmText: string;

  beforeAll(async () => {
    const result = await compile({
      source,
      entryPath: "src/collections.voyd",
      level,
      instrument: true,
      emitWasmText: true,
    });
    artifact = result.artifact;
    wasmText = result.wasmText!;
    w = new WebAssembly.Instance(result.module).exports as Exports;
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

  it("fuses dictionary and fixed-array lookups, including a missing-first match", () => {
    const lookups = artifact.sites.filter(
      (s) =>
        s.span.file.endsWith("src/collections.voyd") &&
        ["prices[key]", "extras[key]"].includes(
          source.slice(s.span.start, s.span.end),
        ),
    );
    for (const op of [
      "dict_index",
      "dict_item",
      "array_in_bounds",
      "array_item",
    ]) {
      expect(
        lookups.filter((s) => s.op === op),
        op,
      ).toHaveLength(optimize ? 1 : 0);
    }
    expect(w.combined(0)).toBe(42);
    expect(w.combined(1)).toBe(13);
  });

  it("finds integer and string keys across growth, snapshots and deletion", () => {
    expect(w.lookup_keys()).toBe(2016);
    if (level === "voyd") {
      const lookup = wasmText
        .split("\n (func ")
        .find((s) => s.split("\n", 1)[0]!.includes("::lookup_keys "));
      for (const type of ["i32", "String", "i64", "u64", "u32"])
        expect(lookup).toContain(`(call $table.index.${type}`);
    }
  });

  it("hashes packed and host-supplied integer rows alike inside composite keys", () => {
    expect(w.row_keys(input())).toBe(42);
  });

  it("distinguishes IEEE equality from key equality across storage types", () => {
    const items = w.$vec(3);
    for (const [i, n] of [0, NaN, 4].entries())
      w.$put(items, i, w["$box.f64"](n));
    const type = artifact.strings.indexOf("Array<f64>");
    expect(w.float_keys(w.$array(type, items))).toBe(42);
    expect(w.text_keys()).toBe(1);
  });

  it("protects a slice receiver only when an endpoint can mutate it", () => {
    const copies = artifact.sites
      .filter(
        (s) => s.op === "copy" && s.span.file.endsWith("src/collections.voyd"),
      )
      .map(({ span }) => span.start);
    expect(copies).toContain(source.indexOf("dirty[resize"));
    expect(copies).not.toContain(source.indexOf("clean[1..]"));
    expect(w.ranges()).toBe(10);
  });

  it("moves a conditional array only when both arms create independent values", () => {
    const copies = artifact.sites
      .filter(
        (s) => s.op === "copy" && s.span.file.endsWith("src/collections.voyd"),
      )
      .map(({ span }) => span.start);
    expect(copies).not.toContain(source.indexOf("if reuse: [40]"));
    expect(copies).toContain(source.indexOf("if reuse: original"));
    expect(copies).toContain(source.indexOf("if reuse: [3]"));
    expect(w.conditional(0)).toBe(46);
    expect(w.conditional(1)).toBe(46);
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
    expect(traversals).toHaveLength(optimize ? 3 : 0);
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
    // Match the literal lengths. The hasher also allocates a one-element
    // Ints scratch vector when array equality is present in a debug build.
    for (const [width, length] of Object.entries({
      Ints: 3,
      Longs: 2,
      Floats: 1,
      Doubles: 1,
    }))
      expect(
        wasmText.includes(`(array.new_fixed $${width} ${length}\n`),
        width,
      ).toBe(optimize);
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
    expect(w.append_products()).toBe(117);
    expect(w.wide()).toBe(2000000001n);
    expect(w.narrow(0.1)).toBe(Math.fround(0.1));
    expect(w.double(-0)).toBe(-0);
  });

  it("packs private wrapper flows and restores nominal values at host boundaries", () => {
    expect(w.prices(100)).toBe(4960);
    expect(w.limits()).toBe(42);
    expect(w.generic_cell(-0)).toBe(-0);
    const product = (item: unknown) =>
      expect(artifact.strings[w.$type(item)]).toMatch(/::Product$/);
    product(w.exported_item());
    const items = w.exported_array();
    expect(w.$size(items)).toBe(1);
    product(w.$item(items, 0));
    if (level === "voyd") {
      const body = (name: string) =>
        wasmText
          .split("\n (func ")
          .find((s) => s.split("\n", 1)[0]!.includes("::" + name + " "));
      expect(body("products")).toContain("(call $array.append.i32");
      expect(body("products")).not.toMatch(/struct\.new|array\.append\.ref/);
      expect(body("prices")).toContain("(call $array.item.i32");
      expect(body("limits")).toContain("(call $array.append.u32");
      expect(body("limits")).toContain("(call $array.item.bool");
      expect(body("prices")).toContain("(call $array.setLocal.i32");
      expect(body("price")).toContain("(param $0 i32)");
      expect(body("generic_cell")).toContain("(call $array.item.f64");
    }
  });

  it("borrows checked reads of immutable or safely observed elements", () => {
    if (optimize) {
      // Binaryen may inline the bounds check and the raw element load.
      // Neither the snapshotting helper nor its copy should remain.
      const bodies = wasmText.split("\n (func ");
      for (const name of ["checked_product", "row_size"]) {
        const body = bodies.find((fn) =>
          fn.split("\n", 1)[0]!.includes(`::${name} `),
        );
        expect(body).toBeDefined();
        expect(body).not.toMatch(/\(call \$(?:array\.at|copy)\s/);
      }
    }
    expect(w.checked_product(0)).toBe(42);
    expect(w.borrowed_row(0)).toBe(2);
    // A later write through the array must leave its saved row alone.
    expect(w.checked_row()).toBe(23);
  });

  it("checks logical lengths across wrapped growth and shared writes", () => {
    expect(w.grow_wrapped(13)).toBe(42);
    if (level === "voyd") {
      const bounds = wasmText
        .split("\n (func ")
        .find((fn) => fn.startsWith("$array.inBounds "));
      expect(bounds).toContain("(struct.get $Ring");
      expect(bounds).not.toContain("(call ");
    }
  });

  it("reuses a stable array bound only for its original index", () => {
    for (const expression of [
      "items.at(i)",
      "row.values.at(j)",
      "row.values.at(pos)",
    ]) {
      const sites = artifact.sites.filter(
        (s) =>
          (s.op === "array_at" || s.op === "array_item") &&
          source.slice(s.span.start, s.span.end) === expression,
      );
      expect(
        sites.map((s) => s.op),
        expression,
      ).toEqual([optimize ? "array_item" : "array_at"]);
    }
    expect(w.indexed(input())).toBe(16);
    expect(w.indexed(input(0))).toBe(16);
  });

  it("checks and detaches array fields after evaluating the operands", () => {
    expect(w.write_fields(0)).toBe(147);
    expect(w.appended_rows()).toBe(4516);
    if (level === "voyd") {
      const functions = wasmText.split("\n (func ");
      const body = functions.find((fn) =>
        fn.split("\n", 1)[0]!.includes("::write_fields "),
      );
      expect(body).toContain("(call $array.setField.i32");
      expect(body).toContain("(call $array.setField.eqref");
      expect(body).toContain("(call $array.set.ref");
      for (const name of [
        "setField.i32",
        "setField.eqref",
        "appendField.i32",
      ]) {
        const helper = functions.find((fn) => fn.startsWith(`$array.${name} `));
        expect(helper).toContain("(call $write.field");
        expect(helper).not.toContain("(call $fieldLens");
      }
    }
  });

  it("preserves unsigned tags across packed and boxed storage and shared writes", () => {
    for (const n of [0, 4]) {
      const word = w.$item(w.boxed_values(n), 0);
      expect(artifact.strings[w.$type(word)]).toBe("u32");
      expect(w["$unbox.i32"](word)).toBe(-1);
    }
    const words = artifact.strings.indexOf("Array<u64>");
    expect(words).toBeGreaterThan(0);
    for (const type of [words, 0]) {
      const items = w.$vec(2);
      w.$put(items, 0, w["$box.u64"](0n));
      w.$put(items, 1, w["$box.u64"](-1n));
      const result = w.wide_words(w.$array(type, items));
      expect(w.$size(result)).toBe(4);
      for (const [i, bits] of [-(1n << 63n), -1n, 0n, -1n].entries()) {
        const word = w.$item(result, i);
        expect(artifact.strings[w.$type(word)]).toBe("u64");
        expect(w["$unbox.i64"](word)).toBe(bits);
      }
    }
    if (level === "voyd") {
      const body = wasmText
        .split("\n (func ")
        .find((fn) => fn.split("\n", 1)[0]!.includes("::boxed_values "));
      expect(body).toContain("(call $array.setLocal.u32");
      expect(body).toContain("(call $array.setField.u32");
      expect(body).not.toContain("(call $op.array_capacity_new");
      const wide = wasmText
        .split("\n (func ")
        .find((fn) => fn.split("\n", 1)[0]!.includes("::wide_words "));
      expect(wide).toContain("(call $array.take.u64");
    }
  });

  it("preserves boolean tags across packed and boxed storage and shared writes", () => {
    const flags = artifact.strings.indexOf("Array<bool>");
    expect(flags).toBeGreaterThan(0);
    for (const type of [flags, 0]) {
      const items = w.$vec(3);
      for (const [i, n] of [0, 1, 0].entries())
        w.$put(items, i, w["$box.bool"](n));
      const result = w.flags(w.$array(type, items));
      expect(w.$size(result)).toBe(4);
      for (const [i, n] of [1, 0, 1, 0].entries()) {
        const value = w.$item(result, i);
        expect(artifact.strings[w.$type(value)]).toBe("bool");
        expect(w["$unbox.bool"](value)).toBe(n);
      }
    }
    if (level === "voyd") {
      const body = wasmText
        .split("\n (func ")
        .find((fn) => fn.split("\n", 1)[0]!.includes("::flags "));
      expect(body).toContain("(call $array.setField.bool");
      expect(body).toContain("(call $array.item.bool");
      expect(body).toContain("(call $array.take.bool");
    }
  });

  it("retains source locations on failed array and byte operations", () => {
    for (const [run, line] of [
      [() => w.prices(-1), "Array<Product>(capacity: n)"],
      [() => w.boxed_values(-1), "Array<u32>(capacity: n)"],
      [() => w.checked(1), "values[index]"],
      [() => w.write_fields(2), "row.values[index]"],
      [() => w.checked_read(-1), "values.at(index)"],
      [() => w.checked_read(1), "values.at(index)"],
      [() => w.checked_product(-1), "products.at(index)"],
      [() => w.checked_product(1), "products.at(index)"],
      [() => w.unproven(0), "full.values.at(i)"],
      [() => w.unproven(1), "short.values.at(j)"],
      [() => w.unproven(2), "shrinking.at(k)"],
      [() => w.unproven(3), "full.values.at(x)"],
      [() => w.unproven(4), "full.values.at(pos + 1)"],
      [() => w.unproven(5), "shrinking.at(a)"],
      [() => w.unproven(6), "full.values.at(b)"],
      [() => w.unproven(7), "full.values.at(c)"],
      [() => w.unproven(8), "full.values.at(d)"],
      [() => w.borrowed_row(1), "rows.at(index)"],
      [() => w.checked_insert(-1), "values.insert(4, at: index)"],
      [() => w.checked_insert(2), "values.insert(4, at: index)"],
      [() => w.checked_truncate(-1), "values.truncate(to: n)"],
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
