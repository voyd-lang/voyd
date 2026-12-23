import { encode } from "@msgpack/msgpack";
import { describe, expect, it, vi } from "vitest";
import type { Artifact, Context, Site } from "../../contract.js";
import {
  dataPrimitives,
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
import { decodeMessage, encodeMessage } from "../messagepack.js";

const context = (
  types: Artifact["types"],
  invokeSync: Context["invokeSync"] = () => {
    throw new Error("unexpected callback");
  },
): Context => ({
  artifact: {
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

const codec =
  (ctx: Context, type: string) =>
  (op: string, ...args: unknown[]) => {
    const site: Site = {
      type: "",
      inputs: [],
      types: [type],
      span: { file: "unit", start: 0, end: 1 },
    };
    return dataPrimitives[op](ctx, site, args) as {
      value: unknown;
      error: { category: string; path: string; kind: unknown };
    };
  };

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
  it("copies Bytes at both sides of a nested union boundary", () => {
    const ctx = context(envelope());
    const decode = prepareDecoder(ctx, "Envelope");
    const input = specimen();
    const converted = decode(input);
    input.contents[1] = 1;
    const output = toHost(ctx, "Envelope", converted) as ReturnType<
      typeof specimen
    >;
    expect(output).toEqual(specimen());
    output.contents[1] = 2;
    expect(toHost(ctx, "Envelope", converted)).toEqual(specimen());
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
    expect(typeOf(codec(context(b), "Envelope")("try_shape_of"))).toBe("None");
    expect(() => prepareDecoder(context(b), "Event")).toThrowError(
      VoydDataError,
    );
  });

  it("decodes JSON scalars consistently in host and DataValue operations", () => {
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
    const call = codec(ctx, "Envelope");
    const encoded = call("encode_json_data", value);
    expect(encoded.value).toMatchObject({
      fields: [
        { name: "offset", value: { value: payload.offset } },
        { name: "contents", value: { value: payload.contents } },
        {
          name: "items",
          value: {
            values: expect.arrayContaining([
              { fields: [{ name: "$variant", value: { value: "Closed" } }] },
            ]),
          },
        },
      ],
    });
    const decoded = call("decode_json_data", encoded.value);
    expect(toHost(ctx, "Envelope", decoded.value)).toEqual(specimen());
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

describe("DTO graph and codecs", () => {
  it("follows independent recursive specializations without losing order or docs", () => {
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
    const ctx = context(types);
    const shape = codec(ctx, "Pair")("shape_of") as unknown as {
      root: {
        fields: {
          shape: { fields: { name: string; shape: { key: string } }[] };
        }[];
      };
      definitions: { key: string; shape: unknown }[];
    };
    expect(shape.definitions).toHaveLength(2);
    expect(new Set(shape.definitions.map((d) => d.key)).size).toBe(2);
    shape.root.fields.forEach(({ shape: node }, index) => {
      expect(node).toMatchObject({
        documentation: { value: "A node." },
        fields: [
          {
            name: "value",
            optional: false,
            documentation: { value: "Payload." },
          },
          { name: "child", optional: true },
        ],
      });
      const [value, ref] = node.fields;
      expect(typeOf(value.shape)).toBe(
        index === 0 ? "I32Shape" : "StringShape",
      );
      expect(typeOf(ref.shape)).toBe("RefShape");
      expect(
        shape.definitions.find(({ key }) => key === ref.shape.key)?.shape,
      ).toEqual(node);
    });
    expect(() => dtoSchema(types, "Pair")).toThrowError(/nonrecursive/);
  });

  it("round-trips both transports with the same nested type", () => {
    const ctx = context(envelope());
    const call = codec(ctx, "Envelope");
    const value = fromHost(ctx, "Envelope", specimen());
    for (const suffix of ["", "_data"]) {
      const encoded = call("encode" + suffix, value);
      expect(typeOf(encoded)).toBe("Ok");
      const decoded = call("decode" + suffix, encoded.value);
      expect(typeOf(decoded)).toBe("Ok");
      expect(toHost(ctx, "Envelope", decoded.value)).toEqual(specimen());
    }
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
    const call = codec(ctx, "Choice");
    for (const suffix of ["", "_data", "_json_data"]) {
      const encoded = call("encode" + suffix, value);
      const decoded = call("decode" + suffix, encoded.value);
      expect(toHost(ctx, "Choice", decoded.value)).toEqual(input);
    }
  });

  it("preserves duplicate keys in DataValue and nested MessagePack maps", () => {
    const call = codec(context(envelope()), "Envelope");
    const field = record("DataField", {
      name: "offset",
      value: variant("DataI64", { value: 0n }),
    });
    const repeated = variant("DataObject", { fields: [field, field] });
    expect(call("decode_data", repeated).error).toMatchObject({
      category: "DuplicateField",
      path: "$.offset",
    });
    // {"items": [{"id": 0, "id": 1}]} cannot be constructed via a JS object.
    const bytes = Uint8Array.of(
      0x81,
      0xa5,
      105,
      116,
      101,
      109,
      115,
      0x91,
      0x82,
      0xa2,
      105,
      100,
      0,
      0xa2,
      105,
      100,
      1,
    );
    expect(call("decode", bytes).error).toMatchObject({
      category: "DuplicateField",
      path: "$.items[0].id",
    });
    expect(call("decode", Uint8Array.of(1, 2)).error.category).toBe(
      "InvalidEncoding",
    );
  });

  it("checks MessagePack lengths, UTF-8 and depth before constructing typed values", () => {
    const decode = (bytes: number[]) =>
      codec(context(envelope()), "Envelope")("decode", Uint8Array.from(bytes));
    // {"k": <malformed UTF-8>}, followed by impossible array and binary sizes.
    expect(decode([0x81, 0xa1, 0x6b, 0xa1, 0xff]).error).toMatchObject({
      category: "InvalidEncoding",
      path: "$.k",
    });
    expect(decode([0xdd, 0xff, 0xff, 0xff, 0xff]).error).toMatchObject({
      category: "InvalidEncoding",
      path: "$[0]",
    });
    expect(decode([0xc6, 0xff, 0xff, 0xff, 0xff]).error.category).toBe(
      "InvalidEncoding",
    );
    expect(decode(Array(130).fill(0x91)).error.category).toBe("LimitExceeded");
    expect(decode([0x81, 1, 2]).error.category).toBe("InvalidEncoding");
    expect(decode([0xd4, 0, 1]).error.category).toBe("InvalidEncoding");
  });

  it("reads canonical MessagePack scalar widths and preserves unusual field names", () => {
    const value = {
      names: ["\ufeff", "ñ".repeat(20), "字".repeat(100)],
      ints: [-32769, -129, -33, -32, 127, 128, 256, 65536],
      wide: [-(2n ** 63n), 2n ** 63n - 1n],
      extra: [null, true, false, Math.PI, new Uint8Array(256)],
      ["__proto__"]: "own field",
    };
    const bytes = encode(value, { useBigInt64: true });
    const padded = Uint8Array.of(0, ...bytes, 0);
    expect(decodeMessage(padded.subarray(1, -1))).toEqual(value);
    expect(decodeMessage(encode(1.5, { forceFloat32: true }))).toBe(1.5);
  });

  it("preserves negative zero without changing integer widths or binary contents", () => {
    const minusZero = encode(-0, { forceIntegerToFloat: true });
    const integer = 9_223_372_036_854_775_807n;
    // A signed zero is the only floating point value in this mixed array.
    // Its bytes also occur as opaque user data in the last element.
    const input = [0, 7, -0, integer, minusZero];
    const encoded = encodeMessage(input);
    expect(encoded).toEqual(
      Uint8Array.of(
        0x95,
        0,
        7,
        ...minusZero,
        ...encode(integer, { useBigInt64: true }),
        ...encode(minusZero),
      ),
    );
    expect(decodeMessage(encoded)).toEqual(input);
    expect(encodeMessage(-0)).toEqual(minusZero);
    expect(codec(context({}), "i32")("encode", -0).value).toEqual(
      Uint8Array.of(0),
    );
  });

  it("matches MessagePack collection headers at the 16-member boundary", () => {
    for (const count of [15, 16]) {
      const entries = Array.from({ length: count }, (_, i) => [`key${i}`, i]);
      const message = { list: entries, fields: Object.fromEntries(entries) };
      expect(encodeMessage(message)).toEqual(encode(message));
    }
  });

  it("applies unknown-field policy at depth and reports exact failing properties", () => {
    const call = codec(context(envelope()), "Envelope");
    const message = (extra: object) => {
      const value = specimen();
      Object.assign(value.items[2], extra);
      return encode(value, { useBigInt64: true });
    };
    expect(call("decode", message({ note: "test" })).error).toMatchObject({
      category: "UnknownField",
      path: "$.items[2].note",
    });
    const ignore = record("DecodeOptions", {
      unknown_fields: variant("IgnoreUnknownFields"),
    });
    expect(typeOf(call("decode", message({ note: "test" }), ignore))).toBe(
      "Ok",
    );
    expect(call("decode", message({ id: false }), ignore).error).toMatchObject({
      category: "TypeMismatch",
      path: "$.items[2].id",
    });
  });

  it("uses the custom representation in all projections and propagates a callback panic", () => {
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
    const call = codec(ctx, "Id");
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
    expect(
      typeOf((call("shape_of") as unknown as { root: unknown }).root),
    ).toBe("I32Shape");
    expect(call("encode", id).value).toEqual(encode(42));
    expect(typeOf(call("encode_data", id).value)).toBe("DataI32");
    expect(call("decode", encode(-1)).error).toMatchObject({
      category: "CustomDtoFailure",
      path: "$",
      kind: { cause: { code: "negative" } },
    });
    expect(() => call("decode", encode(0))).toThrowError("callback panic");
  });
});
