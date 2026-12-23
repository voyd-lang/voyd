import { describe, expect, it } from "vitest";
import type { Context, Place, Site } from "../../contract.js";
import {
  cell,
  copy,
  record,
  typeOf,
  valuePrimitives as ops,
} from "../../values.js";
import type { Deque } from "../deque.js";
import type { Table } from "../table.js";

describe("host value storage", () => {
  it("accounts for table growth separately from two observed snapshot writes", () => {
    const { ctx, site, make } = fixture();
    const original = make();
    for (let i = 0; i < 7; i++) ops.dict_set(ctx, site, [original, i, i]);
    const grown = original.get();
    const smaller = grown.bytes / 2;
    expect(ctx.metrics).toMatchObject({
      growthEvents: 1,
      copiedEntries: 6,
      fullTableCopies: 0,
      allocatedBytes: smaller + grown.bytes,
      peakLiveBytes: smaller + grown.bytes,
    });
    const a = cell(copy(grown));
    const b = cell(copy(grown));
    ops.dict_set(ctx, site, [a, 3, 12]);
    ops.dict_set(ctx, site, [b, 3, 13]);
    ops.dict_set(ctx, site, [a, 4, 14]);
    expect([original, a, b].map((place) => read(ctx, place.get(), 3))).toEqual([
      3, 12, 13,
    ]);
    expect(ctx.metrics).toMatchObject({
      growthEvents: 1,
      copiedEntries: 20,
      fullTableCopies: 2,
      allocatedBytes: smaller + 3 * grown.bytes,
      peakLiveBytes: 3 * grown.bytes,
    });
  });

  it("detaches a dictionary behind a tuple lens, preserving both siblings", () => {
    const { ctx, site, make } = fixture();
    const table = make();
    ops.dict_set(ctx, site, [table, 0, 1]);
    const tuple = ops.tuple(ctx, { ...site, type: "(Dict<i32,i32>,i32)" }, [
      table.get(),
      10,
    ]);
    const current = cell(copy(tuple));
    const left = ops.lens(ctx, { ...site, name: "0" }, [
      current,
    ]) as Place<Table>;
    const right = ops.lens(ctx, { ...site, name: "1" }, [
      current,
    ]) as Place<number>;
    right.set(20);
    ops.dict_set(ctx, site, [left, 0, 2]);
    expect(read(ctx, table.get(), 0)).toBe(1);
    expect(read(ctx, left.get(), 0)).toBe(2);
    expect(right.get()).toBe(20);
    expect(typeOf(current.get())).toBe(typeOf(tuple));
  });

  it("re-reads nested witnesses when a field lens outlives a receiver replacement", () => {
    const { ctx, site } = fixture();
    const boxed = (witness: string, value: unknown) =>
      record("$trait", { witness, value });
    const current = cell(boxed("A", record("A", { value: 1, witness: 2 })));
    const field = ops.lens(ctx, { ...site, name: "value" }, [
      current,
    ]) as Place<number>;
    const next = boxed(
      "Base",
      boxed("B", record("B", { value: 3, witness: 4 })),
    );
    current.set(copy(next));
    field.set(5);
    expect(field.get()).toBe(5);
    expect(ops.field(ctx, { ...site, name: "witness" }, [current.get()])).toBe(
      4,
    );
    expect(current.get()).toMatchObject({
      witness: "Base",
      value: { witness: "B", value: { value: 5, witness: 4 } },
    });
    expect(ops.field(ctx, { ...site, name: "value" }, [next])).toBe(3);
  });

  it("keeps a wrapping probe chain reachable after deleting a colliding entry", () => {
    const { ctx, site, make } = fixture();
    const table = make();
    for (const key of [7, 15, 23, 31, 0])
      ops.dict_set(ctx, site, [table, key, key]);
    ops.dict_remove(ctx, site, [table, 15]);
    for (const key of [7, 23, 31, 0])
      expect(read(ctx, table.get(), key)).toBe(key);
    expect(read(ctx, table.get(), 15)).toBeUndefined();
  });

  it("preserves the full 32-bit state of an empty custom hash stream", () => {
    const { ctx, site } = fixture();
    ctx.artifact.types.Key = { name: "Key", kind: "object", hash: "$hash" };
    const table = cell(
      ops.dict_new(ctx, { ...site, types: ["Key", "i32"] }, []) as Table,
    );
    ctx.invokeSync = (fn) => {
      expect(fn.target).toBe("$hash");
    };
    const key = (n: number) => record("Key", { n });
    ops.dict_set(ctx, site, [table, key(2), 1]);
    ops.dict_set(ctx, site, [table, key(3), 2]);
    expect(read(ctx, table.get(), key(2))).toBe(1);
    expect(read(ctx, table.get(), key(3))).toBe(2);
  });

  it("uses the declared payload shape when comparing optional fields", () => {
    const { ctx } = fixture();
    ctx.artifact.types.Key = {
      name: "Key",
      kind: "object",
      fields: [{ name: "point", type: "XY", optional: true }],
    };
    ctx.artifact.types.XY = {
      name: "XY",
      kind: "record",
      fields: [{ name: "x", type: "i32" }],
    };
    const key = (name: string, value?: unknown) =>
      record("Key", {
        point: record(name, value === undefined ? {} : { value }),
      });
    const equal = (left: unknown, right: unknown) =>
      ops.equal(ctx, { ...site, types: ["Key"] }, [left, right]);
    expect(equal(key("None"), key("None"))).toBe(true);
    expect(equal(key("Some<XY>", { x: 1, y: 2 }), key("Some", { x: 1 }))).toBe(
      true,
    );
    expect(equal(key("Some", { x: 1 }), key("Some", { x: 2 }))).toBe(false);
  });

  it("hashes and compares deep recursive keys without growing the JS stack", () => {
    const { ctx } = fixture();
    ctx.artifact.types.Chain = {
      name: "Chain",
      kind: "object",
      fields: [
        { name: "index", type: "i32" },
        { name: "next", type: "Chain", optional: true },
      ],
    };
    const key = () => {
      let value = record("Chain", { index: 0, next: record("None", {}) });
      for (let index = 1; index < 8192; index++) {
        value = record("Chain", {
          index,
          next: record("Some<Chain>", { value }),
        });
      }
      return value;
    };
    const table = cell(
      ops.dict_new(ctx, { ...site, types: ["Chain", "i32"] }, []) as Table,
    );
    ops.dict_set(ctx, site, [table, key(), 42]);
    expect(read(ctx, table.get(), key())).toBe(42);
  });

  it("stores byte slices as typed subranges of the same backing text", () => {
    const { ctx } = fixture();
    const full = ops.string_as_slice(ctx, site, ["a😀é!"]);
    const first = ops.string_slice(ctx, site, [full, 1, 2]);
    const part = ops.string_slice_bytes(ctx, site, [first, 4, 2]);
    expect(typeOf(part)).toBe("StringSlice");
    expect(ops.string_to_string(ctx, site, [part])).toBe("é");
    expect(ops.string_rune_len(ctx, site, [first])).toBe(2);
    const bytes = (input: unknown) =>
      ops.string_to_bytes(ctx, site, [input]) as Uint8Array;
    expect(bytes(part).buffer).toBe(bytes(full).buffer);
    expect(bytes(part).byteOffset).toBe(bytes(full).byteOffset + 5);
  });

  it("linearizes a wrapped deque during growth while a cursor retains its original slots", () => {
    const { ctx } = fixture();
    const queue = cell(
      ops.deque_new(ctx, { ...site, type: "Deque<i32>" }, []) as Deque,
    );
    const n = queue.get().capacity;
    for (let i = 1; i < n; i++) ops.deque_push_back(ctx, site, [queue, i]);
    ops.deque_push_front(ctx, site, [queue, 0]);
    const cursor = cell(
      ops.iter(ctx, { ...site, type: "StdCursor<i32>" }, [queue.get()]),
    );
    ops.deque_push_front(ctx, site, [queue, -1]);
    expect(typeOf(queue.get())).toBe("Deque<i32>");
    expect(queue.get().capacity).toBeGreaterThan(n);
    expect(ops.deque_pop_back(ctx, site, [queue])).toMatchObject({
      value: n - 1,
    });
    expect(ops.deque_pop_front(ctx, site, [queue])).toMatchObject({
      value: -1,
    });
    for (let i = 0; i < n; i++)
      expect(ops.next(ctx, site, [cursor])).toMatchObject({ value: i });
    expect(typeOf(ops.next(ctx, site, [cursor]))).toBe("None");
  });

  it("does not split multibyte scalars even for an empty slice", () => {
    const { ctx, site } = fixture();
    expect(() => ops.string_slice_bytes(ctx, site, ["é", 1, 0])).toThrow(
      /UTF-8/,
    );
  });

  it("unwinds shared access and retains earlier writes on an exception", () => {
    const { ctx, site } = fixture();
    const ref = ops.ref_new(ctx, site, [1]);
    ctx.invokeSync = (_fn, [place]) => {
      (place as Place<number>).set(7);
      return ops.ref_get(ctx, site, [ref]);
    };
    expect(() => ops.ref_update(ctx, site, [ref, {}])).toThrow(/Conflicting/);
    expect(ops.ref_get(ctx, site, [ref])).toBe(7);
  });
});

describe("bounded value displays", () => {
  it("shows only the declared public shape and leaves executable or shared state opaque", () => {
    const { ctx } = fixture();
    const types = ctx.artifact.types;
    types.User = {
      kind: "object",
      name: "User",
      fields: [
        { name: "id", type: "i32" },
        { name: "key", type: "String", private: true },
        { name: "name", type: "String" },
      ],
    };
    types.Public = {
      kind: "record",
      name: "Public",
      fields: [{ name: "id", type: "i32" }],
    };
    types.Action = { kind: "fn", name: "Action" };
    types.Cell = { kind: "builtin", name: "Ref" };
    const user = record("User", { id: 7, key: "secret", name: "Lin" });
    const closure = { target: "private function", captures: [user] };
    const cell = ops.ref_new(ctx, site, ["secret"]);
    const inputs = [
      "User",
      "String",
      "User",
      "String",
      "Action",
      "String",
      "Cell",
    ];
    const display = ops.text(
      ctx,
      { ...site, inputs, types: inputs.with(2, "Public") },
      [user, " / ", user, " / ", closure, " / ", cell],
    );
    expect(display).toBe(
      'User { id: 7, name: "Lin" } / { id: 7 } / <function> / <Ref>',
    );
  });

  it("bounds deep and wide values while preserving plain scalar text", () => {
    const { ctx } = fixture();
    const types = ctx.artifact.types;
    types.Node = {
      kind: "object",
      name: "Node",
      fields: [{ name: "child", type: "Node" }],
    };
    types.Names = { kind: "builtin", name: "Array", args: ["String"] };
    const format = (input: string, value: unknown) =>
      ops.text(ctx, { ...site, inputs: [input] }, [value]) as string;
    let node = record("Node", {});
    for (let i = 0; i < 100; ++i) node = record("Node", { child: node });
    expect(format("Node", node)).toContain("…");
    expect(format("Names", new Array(100).fill("x"))).toContain("…");
    const long = "x" + "🎵".repeat(5000);
    const abbreviated = format("Names", [long]);
    expect(abbreviated.length).toBeLessThanOrEqual(4096);
    expect(abbreviated.endsWith("…")).toBe(true);
    expect(abbreviated.isWellFormed()).toBe(true);
    expect(format("String", long)).toBe(long);
  });
});

const site: Site = {
  span: { file: "unit", start: 0, end: 1 },
  type: "Dict<i32,i32>",
  inputs: [],
};

function fixture() {
  const unused = (): never => {
    throw new Error("unexpected callback");
  };
  const ctx: Context = {
    artifact: {
      instrument: true,
      sites: [],
      exports: {},
      functions: {},
      tests: [],
      types: {
        [site.type]: { kind: "builtin", name: "Dict", args: ["i32", "i32"] },
      },
    },
    metrics: {
      fullTableCopies: 0,
      copiedEntries: 0,
      allocatedBytes: 0,
      peakLiveBytes: 0,
      growthEvents: 0,
      peakLiveFrames: 0,
    },
    invoke: unused,
    invokeSync: unused,
    panic(_span, message) {
      throw new Error(message);
    },
  };
  return { ctx, site, make: () => cell(ops.dict_new(ctx, site, []) as Table) };
}

function read(ctx: Context, table: Table, key: unknown) {
  return (ops.dict_get(ctx, site, [table, key]) as { value?: unknown }).value;
}
