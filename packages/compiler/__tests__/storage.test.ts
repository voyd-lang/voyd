import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { compile, levels } from "./fixture.js";

const source = readFileSync(new URL("./storage.voyd", import.meta.url), "utf8");
type Functions = Record<string, (...args: unknown[]) => unknown>;

describe.each(levels)("WasmGC storage (%s)", (level) => {
  const optimize = level !== "none";
  let module: WebAssembly.Module;
  let tokens: readonly string[];
  let wasmText: string;
  let hereShape: number;
  let byteSite: number;
  let sliceSite: number;
  let copySites: number[];

  beforeAll(async () => {
    const result = await compile({
      source,
      entryPath: "src/storage.voyd",
      instrument: true,
      level,
      emitWasmText: true,
    });
    module = result.module;
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    tokens = result.artifact.strings;
    copySites = result.artifact.sites
      .filter(
        (site) => site.op === "copy" && site.span.file.endsWith("storage.voyd"),
      )
      .map((site) => site.span.start);
    const alias = Object.entries(result.artifact.types).find(([, t]) =>
      t.canonical?.endsWith("::Seen::Here"),
    );
    hereShape = alias ? tokens.indexOf(alias[0]) : -1;
    byteSite = result.artifact.sites.findIndex(
      (s) =>
        s.op === "bytes_at" &&
        source.slice(s.span.start, s.span.end) === "view.at(index)",
    );
    sliceSite = result.artifact.sites.findIndex(
      (s) =>
        s.op === "bytes_slice" &&
        source.slice(s.span.start, s.span.end) ===
          "window.slice(from: start, len: count)",
    );
    wasmText = result.wasmText!;
  });

  // Fresh instances isolate measurement and panic state. The tests use the
  // module's own accessors, without the JavaScript adapter or a scheduler.
  const instance = () => new WebAssembly.Instance(module).exports as Functions;

  if (level === "voyd") {
    it("shares tags only for the same closed subject and caches byte view lanes", () => {
      // Binaryen can inline these helpers. Inspect the linked module before that step.
      const functions = wasmText.split("\n (func ");
      const body = (name: string) => {
        const fn = functions.find((f) =>
          f.split("\n", 1)[0]!.includes(`::${name} `),
        );
        expect(fn, name).toBeDefined();
        return fn!;
      };
      expect(body("next_signal")).toContain("(param $0 i32) (result i32)");
      expect(body("next_signal")).not.toMatch(
        /op\.record|variant\.empty|call \$type/,
      );
      expect(body("advance_signal")).toContain("(call $array.append.i32");
      expect(body("advance_signal")).toContain("(call $array.item.i32");
      expect(body("advance_signal")).toContain("(call $variant.empty");
      expect(body("zero_code")).toContain("(call $variant.empty");
      expect(body("classify").match(/\(call \$type\s/g)).toHaveLength(1);
      expect(body("classify_pair").match(/\(call \$type\s/g)).toHaveLength(2);
      const layouts = body("distance").match(/struct\.new \$Record\.\d+/g);
      expect(layouts).toHaveLength(6);
      expect(new Set(layouts).size).toBeLessThan(6);
      expect(body("is_here")).toMatch(/\(call \$isType\s/);
      expect(body("view_byte")).toMatch(/\(call \$bytes\.view\s/);
      expect(body("view_byte")).toMatch(
        /\((?:call \$bytes\.read|array\.get_u \$Bytes)\s/,
      );
      expect(body("view_byte")).not.toMatch(/\(call \$(?:bytes\.at|byteLen)\s/);
      expect(body("alternate_bytes")).toMatch(/\(call \$bytes\.view\s/);
      expect(body("alternate_bytes")).not.toMatch(
        /\(call \$(?:bytes\.at|byteLen)\s/,
      );
      expect(body("alternate_views")).not.toContain("(call $text.cast");
      expect(body("escaping_call")).toContain("(call $text.cast");
      expect(body("append_view")).not.toContain("(call $text.cast");
      expect(body("mixed_views")).not.toMatch(
        /\(call \$(?:bytes\.at|text\.cast)\s/,
      );
      for (const name of ["append_view", "append_window"]) {
        expect(body(name)).toContain("(call $text.checkedRange");
        expect(body(name)).toContain("(call $bytes.extendRange");
      }
      expect(body("relay")).toMatch(/\(loop\s/);
      expect(body("relay")).not.toMatch(/\bcall [^\s]+::relay\s/);
    });
  }

  it("round trips fieldless variants through host records and exported arrays", () => {
    const w = instance();
    const type = (value: unknown) => tokens[Number(w.$type(value))];
    const first = w.start_signal();
    expect(type(first)).toMatch(/::Signal::Start$/);
    const raw = w.$record(w.$type(first), w.$keys(first), w.$values(first));
    const second = w.advance_signal(raw);
    expect(type(second)).toMatch(/::Signal::Step$/);
    expect(type(w.advance_signal(second))).toMatch(/::Signal::Stop$/);
    const last = w.$item(w.signal_batch(), 1);
    expect(type(last)).toMatch(/::Signal::Stop$/);
    expect(type(w.advance_signal(last))).toBe(type(first));
  });

  it("accounts for packed i32 columns, growth and two snapshot detachments", () => {
    const w = instance();
    expect(w.copies()).toBe(14);
    const initial = 8 * 3 * Int32Array.BYTES_PER_ELEMENT;
    const grown = 2 * initial;
    expect(w["$metric.growthEvents"]()).toBe(1);
    expect(w["$metric.fullTableCopies"]()).toBe(2);
    expect(w["$metric.copiedEntries"]()).toBe(6 + 7 + 7);
    expect(w["$metric.allocatedBytes"]()).toBe(initial + 3 * grown);
    expect(w["$metric.peakLiveBytes"]()).toBe(3 * grown);
  });

  it("detaches a table behind a tuple lens without overwriting sibling writes", () => {
    const w = instance();
    expect(w.projections()).toBe(20);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
  });

  it("borrows an independent table across field reads and recursive calls", () => {
    const w = instance();
    expect(w.independent()).toBe(10);
    expect(w["$metric.fullTableCopies"]()).toBe(0);
  });

  it("borrows through read-only forwarding and preserves an escaping capture", () => {
    const w = instance();
    expect(w.observe()).toBe(12);
    expect(w["$metric.fullTableCopies"]()).toBe(optimize ? 0 : 1);
    const retained = instance();
    expect(retained.retain()).toBe(98);
    expect(retained["$metric.fullTableCopies"]()).toBe(1);
    // The closure protects its capture. The alias used to construct it
    // only needs a separate snapshot without optimization.
    const reader = source.indexOf("fn save_reader(");
    const alias = source.indexOf("let view = d", reader) + "let view = ".length;
    expect(copySites.includes(alias)).toBe(!optimize);
    expect(copySites).toContain(source.indexOf("view[0]", reader));
    if (level === "voyd") {
      const capture = wasmText
        .split("\n (func ")
        .find((fn) => fn.split("\n", 1)[0]!.includes("::save_reader "));
      expect(capture).toMatch(/\(call \$copy\.leaf\s/);
    }
  });

  it("reuses the tail frame and snapshots a returned table at its destination", () => {
    const w = instance();
    expect(w.retain_result(100_000)).toBe(91);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
    expect(Number(w["$metric.peakLiveFrames"]())).toBeLessThan(10);
  });

  it("transfers a fresh result only when every recursive exit is protected", () => {
    const fresh = instance();
    expect(fresh.change_result(8)).toBe(3);
    expect(fresh.change_result(9)).toBe(5);
    expect(fresh["$metric.fullTableCopies"]()).toBe(optimize ? 0 : 2);
    const mixed = instance();
    expect(mixed.change_choice(8)).toBe(89);
    expect(mixed.change_choice(9)).toBe(85);
  });

  it("borrows across pure defaults and snapshots before an effectful labeled input", () => {
    const w = instance();
    expect(w.defaults()).toBe(912);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
  });

  it("snapshots before a write in a field receiver or an overlapping loan", () => {
    const w = instance();
    expect(w.overlapping()).toBe(123);
    expect(w["$metric.fullTableCopies"]()).toBe(2);
  });

  it("separates sibling projections but protects the parent during a child loan", () => {
    const w = instance();
    expect(w.field_loans()).toBe(115);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
  });

  it("marks a collection directly and walks its nested record sibling", () => {
    if (level === "voyd") expect(wasmText).toContain("(call $record.shareLeaf");
    const w = instance();
    expect(w.mixed_snapshot()).toBe(34);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
  });

  it("keeps sliced string keys, escaped optionals and mutable payloads independent", () => {
    expect(instance().text_keys()).toBe(123);
  });

  it("keeps byte and slice keys stable across buffer growth", () => {
    expect(instance().byte_keys()).toBe(42);
  });

  it("preserves probes across the last slot and an empty custom hash stream", () => {
    const w = instance();
    expect(w.cluster()).toBe(4);
    expect(w.empty_hash()).toBe(2);
  });

  it("traverses optional payloads at their declared width with bounded stack use", () => {
    const w = instance();
    expect(w.optional_payload()).toBe(7);
    expect(w.recursive_key(8192)).toBe(42);
  });

  it("projects native fields in initialization order and accepts generic host records", () => {
    const w = instance();
    // Identical Wasm storage widths do not imply identical names or tags.
    const slots = ["i32", "i32", "i64", "f32", "f64", "eqref"]
      .map((type, i) => `(field $f${i} ${type})`)
      .join(" ");
    expect(wasmText.includes(slots)).toBe(optimize);
    expect(/br_on_cast .*\(ref \$Record\./.test(wasmText)).toBe(optimize);
    for (const reverse of [false, true]) {
      const packet = w.packet(reverse);
      const keys = w.$keys(packet);
      const values = w.$values(packet);
      const prefix = reverse ? ["ready", "count"] : ["count", "ready"];
      const names = [...prefix, "wide", "single", "double", "tag"];
      const types = [
        ...(reverse ? ["bool", "i32"] : ["i32", "bool"]),
        "i64",
        "f32",
        "f64",
        "Some<i32>",
      ];
      expect(w.$len(keys)).toBe(names.length);
      expect(w.$len(values)).toBe(names.length);
      names.forEach((name, i) => {
        expect(w["$unbox.i32"](w.$at(keys, i))).toBe(tokens.indexOf(name));
        expect(w.$type(w.$at(values, i))).toBe(tokens.indexOf(types[i]!));
      });
      expect(w["$unbox.i64"](w.$at(values, 2))).toBe(9007199254740993n);
      expect(w["$unbox.f32"](w.$at(values, 3))).toBe(Math.fround(0.1));
      expect(w["$unbox.f64"](w.$at(values, 4))).toBe(0.1);
      expect(w.count_packet(packet)).toBe(17);
      expect(w.count_packet(w.$record(w.$type(packet), keys, values))).toBe(17);
    }
  });

  it("reads and writes both field orders and detaches shared nested collections", () => {
    const w = instance();
    expect(w.update_batch(false)).toBe(3);
    expect(w.update_batch(true)).toBe(3);
    if (level === "voyd") {
      const functions = wasmText.split("\n (func ");
      // Both constructor orders reach this snapshot. The preferred
      // order can mark the array directly, the other must still detach.
      const snapshot = functions
        .find((fn) => fn.split("\n", 1)[0]!.includes("::update_batch "))
        ?.match(/\(call (\$record\.copy\.\d+)\b/)?.[1];
      const copy = functions.find((fn) => fn.startsWith(`${snapshot} `));
      expect(copy).toContain("(call $record.shareLeaf");
      expect(copy).toMatch(/\(call \$copy\s/);
      for (const op of ["get", "set"]) {
        const accessors = functions.filter((fn) =>
          fn.startsWith(`$record.${op}.`),
        );
        expect(
          accessors.some((fn) => fn.match(/br_on_cast /g)?.length === 2),
        ).toBe(true);
      }
    }
  });

  it("distinguishes equal layouts and accepts canonical and erased host tags", () => {
    const w = instance();
    const units = [
      "Millimeters",
      "Centimeters",
      "Meters",
      "Kilometers",
      "Inches",
      "Feet",
    ];
    units.forEach((unit, i) => {
      const value = w.distance(i);
      expect(tokens[Number(w.$type(value))]).toContain("::Distance::" + unit);
      expect(w["$unbox.i32"](w.$at(w.$values(value), 0))).toBe(i + 1);
    });
    const zero = w.zero_code();
    expect(tokens[Number(w.$type(zero))]).toMatch(/::Code::Zero$/);
    expect(w.$len(w.$values(zero))).toBe(0);
    expect(w.classify(zero)).toBe(0);
    const missing = w.missing_number();
    expect(w.present(missing)).toBe(0);
    // These are implementation checks on the instance's WasmGC helpers.
    expect(w.missing_number()).toBe(missing);
    if (optimize) expect(w.zero_code()).toBe(zero);
    for (const negative of [false, true]) {
      const code = w.code(negative);
      const raw = w.$record(w.$type(code), w.$keys(code), w.$values(code));
      expect(w.classify(code)).toBe(negative ? -7 : 7);
      expect(w.classify(raw)).toBe(negative ? -7 : 7);
    }
    expect(w.classify_pair(w.code(false), w.code(true))).toBe(0);
    expect(w.classify_pair(w.code(false), w.code(false))).toBe(1);
    expect(hereShape).toBeGreaterThan(0);
    expect(w.is_here(w.$record(hereShape, w.$vec(0), w.$vec(0)))).toBe(1);
    const tag = w.$at(w.$values(w.packet(false)), 5);
    const some = w.$record(
      tokens.indexOf("Some"),
      w.$keys(tag),
      w.$values(tag),
    );
    expect(w.present(some)).toBe(1);
  });

  it("keeps both cursors on the prior deque slots during wrapped growth", () => {
    expect(instance().wrapped()).toBe(7);
  });

  it("shares the original backing storage through nested rune and byte slices", () => {
    const w = instance();
    const { bytes, text } = packText(w, tokens, "a😀é!");
    const part = w.part(text);
    expect(w.$type(part)).toBe(tokens.indexOf("StringSlice"));
    expect(decode(w, part)).toBe("é");
    const snapshot = w.$byteSnapshot(part);
    w.$storeByte(snapshot, 1, 0xa8);
    expect(decode(w, part)).toBe("é");
    expect(() => w.$storeByte(snapshot, 2, 0)).toThrow(
      WebAssembly.RuntimeError,
    );
    const page = w.$bytes(2);
    w.$byteCopy(part, page, 0, 2);
    const copied = w.$text(w.$type(part), page, 0, 2);
    expect(decode(w, copied)).toBe("é");
    w.$byteCopy(part, page, 1, 1);
    expect(w.$byte(copied, 0)).toBe(0xa9);
    expect(decode(w, part)).toBe("é");
    w.$byteCopy(part, page, 2, 0);
    for (const [from, count] of [
      [-1, 1],
      [3, 0],
      [1, 2],
      [1, -1],
      [2, 1],
    ]) {
      expect(() => w.$byteCopy(part, page, from, count)).toThrow(
        WebAssembly.RuntimeError,
      );
    }
    expect(() => w.$byteCopy(part, w.$bytes(1), 0, 2)).toThrow(
      WebAssembly.RuntimeError,
    );
    // Changing the second byte of é in the raw input distinguishes a view
    // from a copied buffer, without exporting a backing array from Voyd.
    w.$storeByte(bytes, 6, 0xa8);
    expect(decode(w, part)).toBe("è");
  });

  it("refreshes byte views in loops and evaluates an index only once", () => {
    const w = instance();
    const { text } = packText(w, tokens, "ABCD");
    expect(w.read_views(text)).toBe(65 + 66 + 67 + 65 + 66);
    expect(decode(w, w.mixed_views(text))).toBe("ABCABCBCDBCD");
    const escaped = w.escaped_view(text);
    expect(w.$type(escaped)).toBe(tokens.indexOf("Bytes"));
    expect(decode(w, escaped)).toBe("ABCD");
    // Each tail call replaces both the backing array and the slice bounds.
    expect(w.alternate_views(escaped)).toBe(66 + 67 + 90 + 66 + 67);
    expect(w.$type(w.escaping_call(text))).toBe(tokens.indexOf("Bytes"));
  });

  it("appends only the selected UTF-8 range and keeps the slice check", () => {
    const w = instance();
    const { text, bytes } = packText(w, tokens, "aéb");
    const result = w.append_view(text);
    w.$storeByte(bytes, 2, 0xa8);
    expect(decode(w, result)).toBe(">é");
    for (const input of ["éab", "abéc"]) {
      const fresh = instance();
      const split = packText(fresh, tokens, input).text;
      expect(() => fresh.append_view(split)).toThrow(WebAssembly.RuntimeError);
      expect(decode(fresh, fresh.$panicMessage())).toMatch(/UTF-8/);
    }
  });

  it("appends a nested view into its owner and checks the inner slice site", () => {
    const w = instance();
    expect(decode(w, w.append_window(1, 2))).toBe("0abc9bc");
    expect(decode(w, w.append_window(3, 0))).toBe("0abc9");
    expect(sliceSite).toBeGreaterThanOrEqual(0);
    for (const [start, count] of [
      [-1, 1],
      [1, -1],
      [2, 2],
      [4, 0],
      [1, 0x7fffffff],
    ]) {
      const fresh = instance();
      expect(() => fresh.append_window(start, count)).toThrow(
        WebAssembly.RuntimeError,
      );
      expect(fresh.$panicSite()).toBe(sliceSite);
      expect(decode(fresh, fresh.$panicMessage())).toBe("Slice out of bounds");
    }
  });

  it("checks the logical byte range at the original site on both sides", () => {
    const w = instance();
    const { text, bytes } = packText(w, tokens, "aéb");
    expect(w.view_byte(text, 0)).toBe(512 + 0xc3);
    expect(w.view_byte(text, 1)).toBe(512 + 0xa9);
    w.$storeByte(bytes, 2, 0xa8);
    expect(w.view_byte(text, 1)).toBe(512 + 0xa8);
    expect(byteSite).toBeGreaterThanOrEqual(0);
    for (const index of [-1, 2]) {
      const fresh = instance();
      const input = packText(fresh, tokens, "aéb").text;
      expect(() => fresh.view_byte(input, index)).toThrow(
        WebAssembly.RuntimeError,
      );
      expect(fresh.$panicSite()).toBe(byteSite);
      expect(decode(fresh, fresh.$panicMessage())).toBe(
        "Bytes index out of bounds",
      );
    }
  });

  it("rejects an empty slice that starts on a UTF-8 continuation byte", () => {
    const w = instance();
    expect(() => w.split()).toThrow(WebAssembly.RuntimeError);
    expect(decode(w, w.$panicMessage())).toMatch(/UTF-8/);
  });

  it("transfers spare capacity without changing earlier forks or byte views", () => {
    const w = instance();
    const result = w.fork();
    expect(w.$type(result)).toBe(tokens.indexOf("String"));
    expect(decode(w, result)).toBe("xy xya xyb");
  });

  it("keeps the builder's type and bytes when a shared buffer grows", () => {
    const w = instance();
    const buffer = w.grow_buffer();
    expect(w.$type(buffer)).toBe(tokens.indexOf("ByteBuffer"));
    expect(w.$byteLen(buffer)).toBe(17);
    expect(w.$byte(buffer, 15)).toBe(15);
    expect(w.$byte(buffer, 16)).toBe(255);
    expect(w.$byte(buffer, 17)).toBe(-1);
  });

  it("limits displays to visible fields and hides executable and shared state", () => {
    const w = instance();
    expect(decode(w, w.display())).toBe(
      'User { id: 7, name: "Lin" } / { id: 7 } / <function> / <Ref>',
    );
  });

  it("applies depth, width and UTF-16 limits to each compound value independently", () => {
    const w = instance();
    const input = "x" + "🎵".repeat(5000);
    const { text } = packText(w, tokens, input);
    const [deep, wide, bounded, full] = decode(w, w.bounded(text)).split("|");
    expect(deep).toBe("[[[[[[…]]]]]]");
    expect(wide).toMatch(/, 31, …\]$/);
    expect(bounded).toBe('["x' + "🎵".repeat(2046) + "…");
    expect(full).toBe(input);
  });

  it("formats signed minima, float widths and quoted control bytes", () => {
    const w = instance();
    const quoted = JSON.stringify('a\n\t\b\u0001\r\\"');
    expect(decode(w, w.basic())).toBe(
      `-9223372036854775808 -2147483648 ${Math.fround(0.1)} 0.1 (${quoted}, true, false)`,
    );
  });
});

// The shared fixture contains escaping field addresses. Those would keep
// the fallback update table live even if all the writes below lost it.
it("links the copy path when every field write uses a Wasm local", async () => {
  const result = await compile({
    entryPath: "src/local-update.voyd",
    level: "voyd",
    emitWasmText: true,
    source: `
obj Row { total: i32, items: Array<i32>, active: bool }

pub fn update(order: i32, replace: bool) -> i32
  var row = if
    order == 0: Row { total: 1, items: [2], active: false }
    order == 1: Row { items: [2], total: 1, active: false }
    else: Row { active: false, items: [2], total: 1 }
  let old = row
  row.total = if replace:
    row = Row { total: 0, items: [10], active: false }
    32
  else:
    40
  row.active = true
  assert(row.active and not old.active and old.total == 1 and old.items.at(0) == 2)
  row.total + row.items.at(0)
`,
  });
  expect(result.wasmText).toContain("(call $record.local.");
  expect(result.wasmText).not.toContain("(call $fieldLens");
  const w = new WebAssembly.Instance(result.module).exports as Functions;
  for (const order of [0, 1, 2]) {
    expect(w.update(order, false)).toBe(42);
    expect(w.update(order, true)).toBe(42);
  }
});

function packText(w: Functions, tokens: readonly string[], input: string) {
  const data = new TextEncoder().encode(input);
  const bytes = w.$bytes(data.length);
  data.forEach((b, i) => w.$storeByte(bytes, i, b));
  return {
    bytes,
    text: w.$text(tokens.indexOf("String"), bytes, 0, data.length),
  };
}

function decode(w: Functions, value: unknown) {
  const bytes = Uint8Array.from({ length: Number(w.$byteLen(value)) }, (_, i) =>
    Number(w.$byte(value, i)),
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
