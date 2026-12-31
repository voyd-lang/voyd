import { describe, expect, it, vi } from "vitest";
import type { Artifact, Context } from "../../contract.js";
import {
  dtoSchema,
  encodeJson,
  fromHost,
  planFor,
  prepareDecoder,
  prepareJsonDecoder,
  toHost,
  VoydDataError,
} from "../../data.js";
import { record, typeOf, variant } from "../../values.js";
import { prepareFields, projectOutput } from "../convert.js";

const context = (
  types: Artifact["types"],
  invokeSync: Context["invokeSync"] = () => {
    throw new Error("unexpected callback");
  },
): Context => ({
  artifact: {
    strings: [""],
    types,
    sites: [],
    functions: {},
    exports: {},
    tests: [],
    instrument: false,
  },
  metrics: {
    peakLiveFrames: 0,
    fullTableCopies: 0,
    allocatedBytes: 0,
    copiedEntries: 0,
    growthEvents: 0,
    peakLiveBytes: 0,
  },
  invoke: invokeSync,
  invokeSync,
  panic: (_span, message) => {
    throw new Error(message);
  },
});

const envelope = (): Artifact["types"] => ({
  Envelope: {
    kind: "record",
    name: "Envelope",
    fields: [
      { name: "offset", type: "i64" },
      { name: "contents", type: "Bytes" },
      { name: "items", type: "Array<Event>" },
    ],
  },
  "Array<Event>": { kind: "builtin", name: "Array", args: ["Event"] },
  Event: {
    kind: "union",
    name: "Event",
    variants: ["events::Open", "events::Closed"],
  },
  "events::Open": {
    kind: "object",
    name: "Open",
    fields: [
      { name: "id", type: "i32" },
      { name: "caption", type: "String", optional: true },
    ],
  },
  "events::Closed": { kind: "object", name: "Closed", fields: [] },
});

const specimen = () => ({
  offset: -9_223_372_036_854_775_808n,
  contents: Uint8Array.of(0, 255),
  items: [
    { $variant: "Closed" },
    { $variant: "Open", id: 4, caption: "🗒" },
    { $variant: "Open", id: 7 },
  ],
});

describe("typed JS data", () => {
  it("validates guest strings and reports the first invalid array index", () => {
    const ctx = context({
      "Array<String>": { kind: "builtin", name: "Array", args: ["String"] },
    });
    const project = (root: unknown[]) =>
      projectOutput(ctx, "Array<String>", {
        root,
        unpack: (value) => value,
        array: (value) => (Array.isArray(value) ? value.slice() : undefined),
      });
    expect(project([])).toEqual([]);
    expect(project(["", "🗒"])).toEqual(["", "🗒"]);
    for (const bad of [42, "\ud800", "\udfff"]) {
      expect(() => project(["🗒", "", bad, null])).toThrowError(
        /TypeMismatch at \$\[2\]/,
      );
    }
  });

  it("projects nested variants and optionals with the same checks as older modules", () => {
    const ctx = context(envelope());
    const root = fromHost(ctx, "Envelope", specimen()) as {
      items: Record<string, unknown>[];
    };
    const unpack = vi.fn((value: unknown) => value);
    const guest: Parameters<typeof projectOutput>[2] = {
      root,
      unpack,
      array: (value) => (Array.isArray(value) ? value.slice() : undefined),
      records: {
        type: typeOf,
        someValue: (value) => (value as { value: unknown }).value,
        layout: (plan) =>
          prepareFields(
            plan,
            (name) => (value) => (value as Record<string, unknown>)[name],
          ),
      },
    };
    expect(projectOutput(ctx, "Envelope", guest)).toStrictEqual(specimen());
    expect(unpack).not.toHaveBeenCalledWith(root);
    expect(unpack).not.toHaveBeenCalledWith(root.items[1]);

    const legacy = { ...guest, records: undefined };
    expect(projectOutput(ctx, "Envelope", legacy)).toStrictEqual(specimen());
    const optional = context({
      Detail: {
        kind: "object",
        name: "Detail",
        fields: [
          { name: "id", type: "i32" },
          { name: "label", type: "String", optional: true },
          { name: "__proto__", type: "i32", optional: true },
          { name: "constructor", type: "i32" },
        ],
      },
    });
    for (const fields of [
      { id: 1, constructor: 2 },
      { id: 1, ["__proto__"]: 3, constructor: 2 },
      { id: 1, label: "test", ["__proto__"]: 3, constructor: 2 },
    ]) {
      const root = fromHost(optional, "Detail", fields);
      const result = projectOutput(optional, "Detail", {
        ...guest,
        root,
      }) as object;
      expect(result).toStrictEqual(fields);
      expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
      expect(Object.keys(result)).toEqual(Object.keys(fields));
      expect(Object.getOwnPropertyDescriptor(result, "__proto__")).toEqual(
        Object.getOwnPropertyDescriptor(fields, "__proto__"),
      );
    }
    for (const reader of [guest, legacy]) {
      root.items[1].caption = variant("Some", { value: 42 });
      expect(() => projectOutput(ctx, "Envelope", reader)).toThrowError(
        /TypeMismatch at \$\.items\[1\]\.caption/,
      );
      root.items[1].caption = variant("Invalid");
      expect(() => projectOutput(ctx, "Envelope", reader)).toThrowError(
        /TypeMismatch at \$\.items\[1\]\.caption/,
      );
    }
  });

  it("copies Bytes at both sides of a nested union boundary", () => {
    const ctx = context(envelope());
    const decode = prepareDecoder(ctx, "Envelope");
    const input = specimen();
    const iterator = vi.fn(() => [7][Symbol.iterator]());
    Object.defineProperty(input.contents, Symbol.iterator, { value: iterator });
    const converted = decode(input);
    expect(iterator).not.toHaveBeenCalled();
    input.contents[1] = 1;
    const output = toHost(ctx, "Envelope", converted) as ReturnType<
      typeof specimen
    >;
    expect(output).toEqual(specimen());
    output.contents[1] = 2;
    expect(toHost(ctx, "Envelope", converted)).toEqual(specimen());

    const detached = specimen();
    const { buffer } = detached.contents;
    structuredClone(buffer, { transfer: [buffer] });
    expect(() => decode(detached)).toThrowError(/TypeMismatch at \$\.contents/);
  });

  it("checks input types before using fields and never evaluates a getter", () => {
    const ctx = context(envelope());
    const decode = prepareDecoder(ctx, "Envelope");
    const read = vi.fn(() => 1n);
    const input = Object.defineProperty(specimen(), "offset", {
      get: read,
      enumerable: true,
    });
    expect(() => decode(input)).toThrowError(/TypeMismatch at \$\.offset/);
    expect(read).not.toHaveBeenCalled();
    expect(() => decode({ ...specimen(), offset: 2n ** 63n })).toThrowError(
      /i64/,
    );
    expect(() =>
      decode({ ...specimen(), offset: Number.MAX_SAFE_INTEGER + 1 }),
    ).toThrowError(/i64/);
    expect(() =>
      decode({
        ...specimen(),
        items: [{ $variant: "Open", id: 42, caption: null }],
      }),
    ).toThrowError(/TypeMismatch at \$\.items\[0\]\.caption/);
    expect(() =>
      decode({ ...specimen(), items: [{ $variant: "New" }] }),
    ).toThrowError(/InvalidVariant at \$\.items\[0\]/);
  });

  it("isolates prepared graphs by artifact and rejects an unselected invalid branch", () => {
    const a = envelope();
    const b = envelope();
    b["events::Closed"].fields?.push({
      name: "secret",
      type: "String",
      private: true,
    });
    expect(planFor(a, "Event")).toBe(planFor(a, "Event"));
    expect(() => prepareDecoder(context(b), "Envelope")).toThrowError(
      VoydDataError,
    );
    expect(() => prepareDecoder(context(b), "Event")).toThrowError(
      VoydDataError,
    );
  });

  it("decodes decimal i64 and canonical Base64 in host JSON", () => {
    const ctx = context(envelope());
    const decode = prepareJsonDecoder(ctx, "Envelope");
    const payload = JSON.parse(encodeJson(specimen()));
    expect(payload).toEqual({
      ...specimen(),
      offset: "-9223372036854775808",
      contents: "AP8=",
    });
    const value = decode(payload);
    expect(toHost(ctx, "Envelope", value)).toEqual(specimen());
    expect(() => decode({ ...payload, contents: "AP8" })).toThrowError(
      /TypeMismatch at \$\.contents/,
    );
    const f32 = prepareJsonDecoder(ctx, "f32");
    expect(() => f32(Number.MAX_VALUE)).toThrowError(/finite JSON number/);
    expect(() => encodeJson(NaN)).toThrowError(/finite JSON number/);
    expect(
      JSON.parse(encodeJson({ $variant: "Ok", value: undefined })),
    ).toEqual({
      $variant: "Ok",
      value: null,
    });
  });
});

describe("prepared DTO plans", () => {
  it("closes recursive graph edges independently for each specialization", () => {
    const types: Artifact["types"] = {
      Pair: {
        kind: "record",
        name: "Pair",
        fields: [
          { name: "n", type: "Node<i32>" },
          { name: "s", type: "Node<String>" },
        ],
      },
    };
    for (const type of ["i32", "String"]) {
      const id = `Node<${type}>`;
      types[id] = {
        kind: "object",
        name: "Node",
        doc: "A node.",
        fields: [
          { name: "value", type, doc: "Payload." },
          { name: "child", type: id, optional: true },
        ],
      };
    }

    const plan = planFor(types, "Pair");
    if (plan.kind !== "record") throw new Error("Expected a record");
    const [first, second] = plan.fields.map((field) => field.type);
    expect(first).not.toBe(second);
    for (const [index, node] of [first, second].entries()) {
      if (node.kind !== "record") throw new Error("Expected a Node");
      const [value, ref] = node.fields;
      expect(node.doc).toBe("A node.");
      expect(value.type.id).toBe(index === 0 ? "i32" : "String");
      expect(value.doc).toBe("Payload.");
      expect(ref.optional).toBe(true);
      expect(ref.type).toBe(node);
    }
    expect(() => dtoSchema(types, "Pair")).toThrowError(/nonrecursive/);

    const decode = prepareDecoder(context(types), "Node<i32>");
    const cyclic: { value: number; child?: unknown } = { value: 1 };
    cyclic.child = cyclic;
    expect(() => decode(cyclic)).toThrowError(/LimitExceeded/);
  });

  it("separates quoted user fields from union discriminators and JS prototypes", () => {
    const ctx = context({
      Choice: { kind: "union", name: "Choice", variants: ["Entry"] },
      Entry: {
        kind: "object",
        name: "Entry",
        fields: [
          { name: "$variant", type: "String" },
          { name: "__proto__", type: "i32" },
        ],
      },
    });
    const input = {
      $variant: "Entry",
      value: { $variant: "user", ["__proto__"]: 9 },
    };
    const value = fromHost(ctx, "Choice", input);

    const result = toHost(ctx, "Choice", value) as typeof input;
    expect(result).toEqual(input);
    expect(Object.hasOwn(result.value, "__proto__")).toBe(true);
    expect(() =>
      fromHost(ctx, "Choice", {
        ...input,
        value: { ...input.value, "alias.field": true },
      }),
    ).toThrowError(/UnknownField at \$\.value\["alias\.field"\]/);
  });

  it("uses the requested context for custom DTOs and propagates a callback panic", () => {
    const types: Artifact["types"] = {
      Id: {
        kind: "object",
        name: "Id",
        fields: [{ name: "raw", type: "i32", private: true }],
        custom: { representation: "i32", read: "$read", write: "$write" },
      },
      Empty: { kind: "object", name: "Empty", fields: [] },
      Choice: { kind: "union", name: "Choice", variants: ["Id", "Empty"] },
    };
    const ctx = context(types, ({ target }, [value]) => {
      if (target === "$write") return (value as { raw: number }).raw;
      if (value === 0) throw new Error("callback panic");
      if (value === -1)
        return variant("Err", {
          error: record("CustomDtoError", {
            code: "negative",
            message: "must be positive",
          }),
        });
      return variant("Ok", { value: record("Id", { raw: value }) });
    });
    const id = fromHost(ctx, "Id", 42);
    expect(toHost(ctx, "Id", id)).toBe(42);
    const input = { $variant: "Id", value: 42 };
    const startup = { ...ctx, invokeSync: vi.fn() };
    const decodeChoice = prepareDecoder(startup, "Choice");
    const choice = decodeChoice(input, ctx);
    expect(startup.invokeSync).not.toHaveBeenCalled();
    expect(toHost(ctx, "Choice", choice)).toEqual(input);
    expect(() => decodeChoice(input, context(types))).toThrowError(
      /another Wasm artifact/,
    );
    expect(dtoSchema(types, "Id")).toEqual({ kind: "i32" });

    expect(() => fromHost(ctx, "Id", -1)).toThrowError(
      /CustomDtoFailure at \$: must be positive/,
    );
    expect(() => fromHost(ctx, "Id", 0)).toThrowError("callback panic");
  });
});
