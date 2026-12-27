import { gcContinuations } from "../continuations/gc.js";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { compile, levels } from "./fixture.js";
import { Program } from "../plan.js";
import { runtimeExports } from "@voyd-lang/lib/wasm-exports.js";
import binaryen from "binaryen";
import { link } from "../wasm/link.js";

const source = readFileSync(new URL("./storage.voyd", import.meta.url), "utf8");
type Functions = Record<string, (...args: unknown[]) => unknown>;

describe.each(levels)("WasmGC storage (%s)", (level) => {
  const optimize = level !== "none";
  let module: WebAssembly.Module;
  let tokens: readonly string[];
  let wasmText: string;
  let hereShape: number;
  let byteSite: number;

  beforeAll(async () => {
    const result = await compile({
      source,
      entryPath: "src/storage.voyd",
      instrument: true,
      level,
      emitWasmText: true,
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    module = new WebAssembly.Module(Uint8Array.from(result.wasm));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    tokens = result.artifact.strings;
    const alias = Object.entries(result.artifact.types).find(([, t]) =>
      t.canonical?.endsWith("::Seen::Here"),
    );
    hereShape = alias ? tokens.indexOf(alias[0]) : -1;
    byteSite = result.artifact.sites.findIndex(
      (s) =>
        s.op === "bytes_at" &&
        source.slice(s.span.start, s.span.end) === "view.at(index)",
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
      if (process.env.VOYD_SELFHOST_COMPILER) {
        expect(body("next_signal")).toContain("(param $0 i32) (result i32)");
        expect(body("next_signal")).not.toMatch(
          /op\.record|variant\.empty|call \$type/,
        );
        expect(body("advance_signal")).toContain("(call $array.append.i32");
        expect(body("advance_signal")).toContain("(call $array.item.i32");
        expect(body("advance_signal")).toContain("(call $variant.empty");
      }
      expect(body("classify").match(/\(call \$type\s/g)).toHaveLength(1);
      expect(body("classify_pair").match(/\(call \$type\s/g)).toHaveLength(2);
      expect(body("is_here")).toMatch(/\(call \$isType\s/);
      expect(body("view_byte")).toMatch(/\(call \$bytes\.view\s/);
      expect(body("view_byte")).toMatch(
        /\((?:call \$bytes\.read|array\.get_u \$Bytes)\s/,
      );
      expect(body("view_byte")).not.toMatch(/\(call \$(?:bytes\.at|byteLen)\s/);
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
  });

  it("reuses the tail frame and snapshots a returned table at its destination", () => {
    const w = instance();
    expect(w.retain_result(100_000)).toBe(91);
    expect(w["$metric.fullTableCopies"]()).toBe(1);
    expect(Number(w["$metric.peakLiveFrames"]())).toBeLessThan(10);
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

  it("keeps sliced string keys, escaped optionals and mutable payloads independent", () => {
    expect(instance().text_keys()).toBe(123);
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

  it("detaches nested collections before updating a record through a lens", () => {
    expect(instance().update_batch()).toBe(3);
  });

  it("distinguishes equal layouts and accepts canonical and erased host tags", () => {
    const w = instance();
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
    // Changing the second byte of é in the raw input distinguishes a view
    // from a copied buffer, without exporting a backing array from Voyd.
    w.$storeByte(bytes, 6, 0xa8);
    expect(decode(w, part)).toBe("è");
  });

  it("refreshes byte views in loops and evaluates an index only once", () => {
    const w = instance();
    const { text } = packText(w, tokens, "ABCD");
    expect(w.read_views(text)).toBe(65 + 66 + 67 + 65 + 66);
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

it("re-reads nested witnesses when a field lens outlives receiver replacement", () => {
  // A stale lens cannot be built by an overlapping source-level loan. Exercise
  // the storage implementation directly, exposing only this test's helpers.
  const program = new Program(
    { functions: [], types: {}, tests: [] },
    {},
    gcContinuations,
  );
  const span = { file: "witness.voyd", start: 0, end: 1 };
  for (const type of ["A", "B", "Base"]) {
    program.artifact.sites.push({
      op: "trait",
      span,
      type: "View",
      inputs: [type],
    });
  }
  const value = program.id("value");
  const witness = program.id("witness");
  const mod = link(program);
  try {
    // Check the declared wire signatures against actual linked functions,
    // including helpers omitted on programs that never use the feature.
    for (const [name, signature] of Object.entries(runtimeExports)) {
      const internal = name.slice(1);
      const fn = binaryen.getFunctionInfo(mod.getFunction(internal));
      const types = signature.map((type) =>
        type === "void" ? binaryen.none : binaryen[type],
      );
      expect(binaryen.expandType(fn.params), name).toEqual(types.slice(0, -1));
      expect(fn.results, name).toBe(types.at(-1));
      if (!mod.getExport(name)) mod.addFunctionExport(internal, name);
    }
    for (const name of [
      "op.trait",
      "trait.value",
      "data",
      "fieldLens",
      "field",
    ])
      mod.addFunctionExport(name, name);
    const m = new WebAssembly.Module(Uint8Array.from(mod.emitBinary()));
    const w = new WebAssembly.Instance(m).exports as Functions;
    const pack = (...items: unknown[]) => {
      const vec = w.$vec(items.length);
      items.forEach((item, i) => w.$put(vec, i, item));
      return vec;
    };
    const box = w["$box.i32"];
    const read = w["$unbox.i32"];
    const keys = pack(box(value), box(witness));
    const wrap = (site: number, item: unknown) =>
      w["op.trait"](site, pack(item));
    const first = w.$record(program.id("A"), keys, pack(box(1), box(2)));
    const other = w.$record(program.id("B"), keys, pack(box(3), box(4)));
    const root = w.$cell(wrap(0, first));
    const held = w.fieldLens(root, value);
    const replacement = wrap(2, wrap(1, other));
    w.$write(root, w.$copy(replacement));
    w.$write(held, box(5));
    const witnessId = (trait: unknown) => read(w.$at(w.data(trait), 0));
    const updated = w.$read(root);
    expect(witnessId(updated)).toBe(program.id("Base"));
    expect(witnessId(w["trait.value"](updated))).toBe(program.id("B"));
    expect(read(w.$read(held))).toBe(5);
    expect(read(w.field(updated, witness))).toBe(4);
    expect(read(w.field(replacement, value))).toBe(3);
  } finally {
    mod.dispose();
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
