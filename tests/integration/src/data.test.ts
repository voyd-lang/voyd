import { sdk } from "../../sdk.js";
import {
  grant,
  type CompileSuccessResult,
  type EffectHandler,
} from "@voyd-lang/sdk";
import { defineVoydPackageAdapter } from "@voyd-lang/sdk/js-host";
import { beforeAll, describe, expect, it } from "vitest";

// One compilation per mode covers all three in-module codecs. Hand-written
// MessagePack bytes keep the reader and writer independent of each other.
const source = `
use std::meta::{ Shape, ShapeDefinition, shape_of, try_shape_of }
use std::data::{ CustomDto, CustomDtoError, DecodeError, DataValue }
use std::data::{ DecodeOptions, IgnoreUnknownFields }
use std::data::decode as decode_data
use std::data::encode as encode_data
use std::msgpack::{ encode, decode }
use std::json

/// A chain element.
pub obj Node<T> {
  /// Original value.
  item: T,
  next?: Node<T>
}

pub fn forward(chain: Node<i64>) -> Node<i64> = chain

pub obj Row { __proto__: i32, constructor: String, contents: Bytes }

pub fn rows(contents: Bytes) -> Array<Row>
  let row = Row { contents, constructor: "value", __proto__: 42 }
  [row, row]

type Roots = { numbers: Node<i32>, texts: Node<String> }

pub fn graph() -> Shape
  shape_of<Roots>()

pub fn resolve_in(graph: Shape, key: String) -> Optional<ShapeDefinition>
  graph.resolve(key)

/// Preserve forward order.
type Forward = {
  /// First X.
  x: i32,
  y: i32
}

/// Preserve reverse order.
type Reverse = {
  /// First Y.
  y: i32,
  x: i32
}

pub union Choice
  /// The only choice.
  Select { index: i32 }

pub fn singleton(value: Choice) -> Choice
  match value
    Select { index }: Choice::Select { index: index + 1 }

type ReversedActions = Action::Stop | Action::Store

fn inspect<T>() -> Shape
  shape_of<T>()

fn inspect_handler<T>(handler: fn(T) -> i32) -> Shape
  shape_of<T>()

fn first_x(data: Forward) -> i32 = data.x
fn first_y(data: Reverse) -> i32 = data.y

pub fn layouts() -> Array<Shape>
  [
    inspect_handler(first_x),
    inspect_handler(first_y),
    inspect<Action>(),
    inspect<ReversedActions>(),
    inspect<Choice>(),
    inspect<{ a: Node<Forward>, b: Node<Reverse> }>()
  ]

pub obj Identifier { priv raw: i32 }

impl CustomDto<Identifier, i32> for Identifier
  fn write(value: Identifier) -> i32
    value.raw + 1

  fn read(value: i32) -> Result<Identifier, CustomDtoError>
    if value == -2:
      panic("callback panic")
    if value <= 0:
      Err { error: CustomDtoError { code: "positive", message: "must be positive" } }
    else:
      Ok { value: Identifier { raw: value - 1 } }

pub union Action
  Store { id: Identifier, label?: String }
  Stop

@external(id: "tests:data/order@1")
pub fn choose(rows: Array<Reverse>, action: Action) -> Reverse

@external(id: "tests:data/counter@1")
pub fn increment(value: i32) -> i32

obj Counter { n: i32 }

impl CustomDto<Counter, i32> for Counter
  fn write(value: Counter) -> i32
    increment(value.n)

  fn read(value: i32) -> Result<Counter, CustomDtoError>
    Ok { value: Counter { n: increment(value) } }

pub fn convert_counter(value: Counter) -> Result<Counter, json::JsonFailure>
  let text = json::encode<Counter>(value)?
  json::decode<Counter>(text)

pub obj Packet {
  sequence: i64,
  body: Bytes,
  items: Array<Action>
}

@effect(id: "voyd.tests.data")
pub trait Exchange
  @operation(id: "voyd.tests.data.exchange")
  fn exchange(self, packet: Packet) -> Packet

pub fn via_host(packet: Packet): Exchange -> Packet
  Exchange::exchange(packet)

pub fn via_msgpack(packet: Packet) -> Result<Packet, DecodeError>
  let bytes = encode<Packet>(packet)?
  decode<Packet>(bytes)

pub fn via_data(packet: Packet) -> Result<Packet, DecodeError>
  let data = encode_data<Packet>(packet)?
  decode_data<Packet>(data)

type Sample = { sequence: i32, readings: Array<f32>, offset: f64 }

pub fn sample(value: Sample) -> Result<Sample, DecodeError>
  let bytes = encode<Sample>(value)?
  decode<Sample>(bytes)

pub fn write_json(packet: Packet) -> Result<String, json::JsonFailure>
  json::encode<Packet>(packet)

pub fn read_json(source: String) -> Result<Packet, json::JsonFailure>
  json::decode<Packet>(source)

pub fn validate(input: DataValue) -> Result<Packet, DecodeError>
  decode_data<Packet>(input)

pub fn stored() -> Identifier
  Identifier { raw: 6 }

pub fn encoded() -> Result<Bytes, DecodeError>
  encode<Identifier>(stored())

pub fn decoded(bytes: Bytes) -> Result<Identifier, DecodeError>
  decode<Identifier>(bytes)

pub fn stored_shape() -> Shape
  shape_of<Identifier>()

pub fn stored_data() -> Result<DataValue, DecodeError>
  encode_data<Identifier>(stored())

obj Private { priv secret: i32 }
type Hidden = Private | Action::Stop

pub fn hidden() -> Optional<Shape>
  try_shape_of<Array<Hidden>>()

pub union Escaped
  Entry { '$variant': String, __proto__: i32 }
  'object'
  'undefined'

pub fn read_escaped(input: String) -> Result<Escaped, json::JsonFailure>
  json::decode<Escaped>(input)

pub fn quoted(value: Escaped) -> Result<Escaped, json::JsonFailure>
  let data = encode_data<Escaped>(value)?
  let first = decode_data<Escaped>(data)?
  let bytes = encode<Escaped>(first)?
  let second = decode<Escaped>(bytes)?
  let text = json::encode<Escaped>(second)?
  json::decode<Escaped>(text)

type Scalars = (Array<String>, Array<i32>, i64, i64, bool, bool, f64, f64, Bytes, void)

pub fn write_scalars(values: Scalars) -> Result<Bytes, DecodeError>
  encode<Scalars>(values)

pub fn read_scalars(bytes: Bytes) -> Result<Scalars, DecodeError>
  decode<Scalars>(bytes)

type Headers = ({
  a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32,
  i: i32, j: i32, k: i32, l: i32, m: i32, n: i32, o: i32, p?: i32
}, Array<i32>)

pub fn write_headers(values: Headers) -> Result<Bytes, DecodeError>
  encode<Headers>(values)

pub fn read_headers(bytes: Bytes) -> Result<Headers, DecodeError>
  decode<Headers>(bytes)

type Payload = { items: Array<{ id: i32 }> }

pub fn read_payload(bytes: Bytes, ignore: bool) -> Result<Payload, DecodeError>
  if ignore:
    let options = DecodeOptions { unknown_fields: IgnoreUnknownFields {} }
    decode<Payload>(bytes, options: options)
  else:
    decode<Payload>(bytes)

pub obj Branch { priv children: Array<Branch> }

impl CustomDto<Branch, Array<Branch>> for Branch
  fn write(value: Branch) -> Array<Branch>
    value.children

  fn read(value: Array<Branch>) -> Result<Branch, CustomDtoError>
    Ok { value: Branch { children: value } }

pub fn branch_shape() -> Shape
  shape_of<Branch>()

pub fn tree(value: Branch) -> Result<Branch, DecodeError>
  let bytes = encode<Branch>(value)?
  decode<Branch>(bytes)
`;

const packet = {
  sequence: 9_223_372_036_854_775_807n,
  body: Uint8Array.of(0, 128, 255),
  items: [{ $variant: "Stop" }, { $variant: "Store", id: 7, label: "Málaga" }],
};

type ShapeNode = {
  $variant: string;
  fields: { name: string; optional: boolean; shape: ShapeNode }[];
  key: string;
};

const hex = (bytes: string) =>
  Uint8Array.from(Buffer.from(bytes.replaceAll(" ", ""), "hex"));
const utf8 = (text: string) => new TextEncoder().encode(text);

describe.each([false, true])("data through Wasm (optimize=%s)", (optimize) => {
  let program: CompileSuccessResult<unknown>;
  beforeAll(async () => {
    const result = await sdk.compile({ source, optimize });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    program = result;
  });

  it("round-trips optional fields used only by the host", async () => {
    const chain = { item: 41n, next: { item: 42n } };
    await expect(
      program.run({ entryName: "forward", args: [chain] }),
    ).resolves.toStrictEqual(chain);
  });

  it("projects distinct rows with ordinary own keys in declaration order", async () => {
    const contents = Uint8Array.of(7, 8);
    const rows = await program.run<{ contents: Uint8Array }[]>({
      entryName: "rows",
      args: [contents],
    });
    const expected = { ["__proto__"]: 42, constructor: "value", contents };
    expect(rows).toStrictEqual([expected, expected]);
    expect(Object.keys(rows[0]!)).toEqual(Object.keys(expected));
    expect(Object.getPrototypeOf(rows[0]!)).toBe(Object.prototype);
    expect(rows[0]).not.toBe(rows[1]);
    rows[0]!.contents[0] = 9;
    expect(rows[1]!.contents[0]).toBe(7);
    expect(contents[0]).toBe(7);
  });

  it("round-trips byte slices across full pages and partial final chunks", async () => {
    const page = 65_536;
    const data = Uint8Array.from(
      { length: page * 2 + 24 },
      (_, i) => (i * 31 + Math.floor(i / page)) & 255,
    );
    for (const length of [
      63,
      64,
      65,
      page - 1,
      page,
      page * 2 + 15,
      ...Array.from({ length: 8 }, (_, i) => page + 8 + i),
    ]) {
      const input = data.subarray(3, 3 + length);
      const rows = await program.run<{ contents: Uint8Array }[]>({
        entryName: "rows",
        args: [input],
      });
      expect(
        Buffer.from(input).equals(rows[0]!.contents),
        `length ${length}`,
      ).toBe(true);
    }
  });

  it("preserves an adapter contract when equivalent aliases appear in another order", async () => {
    // Forward and ReversedActions are declared earlier than the types in the
    // external signature. An adapter built from the published API must match.
    const row = {
      kind: "record",
      fields: [
        { name: "y", schema: { kind: "i32" } },
        { name: "x", schema: { kind: "i32" } },
      ],
    } as const;
    const action = {
      kind: "union",
      variants: [
        {
          name: "Store",
          fields: [
            { name: "id", schema: { kind: "i32" } },
            { name: "label", schema: { kind: "string" }, optional: true },
          ],
        },
        { name: "Stop", fields: [] },
      ],
    } as const;
    const interfaceId = "tests:data/order@1";
    const adapter = defineVoydPackageAdapter(
      {
        packageName: "tests-order",
        abiVersion: 1,
        functions: [
          {
            kind: "sync",
            interfaceId,
            functionName: "choose",
            capabilities: [],
            params: [{ kind: "array", element: row }, action],
            result: row,
          },
        ],
      },
      {
        [interfaceId]: {
          choose(rows: { y: number; x: number }[], selected: { id: number }) {
            return rows[selected.id];
          },
        },
      },
    );
    expect(
      program.external.functions.filter((fn) => fn.interfaceId === interfaceId),
    ).toEqual(adapter.contract.functions);
    const rows = [
      { y: 2, x: 1 },
      { y: 4, x: 3 },
    ];
    expect(
      await program.run({
        entryName: "choose",
        args: [rows, { $variant: "Store", id: 1 }],
        grants: [grant.adapter(adapter)],
      }),
    ).toEqual(rows[1]);
  });

  it("allows synchronous adapters in host and in-module CustomDto callbacks", async () => {
    const interfaceId = "tests:data/counter@1";
    const calls: number[] = [];
    const adapter = defineVoydPackageAdapter(
      {
        packageName: "tests-counter",
        abiVersion: 1,
        functions: [
          {
            kind: "sync",
            interfaceId,
            functionName: "increment",
            capabilities: [],
            params: [{ kind: "i32" }],
            result: { kind: "i32" },
          },
        ],
      },
      {
        [interfaceId]: {
          increment(value: number) {
            calls.push(value);
            return value + 1;
          },
        },
      },
    );
    const result = await program.run({
      entryName: "convert_counter",
      args: [2],
      grants: [grant.adapter(adapter)],
    });
    // Host read, JSON write, JSON read, host write.
    expect(calls).toEqual([2, 3, 4, 5]);
    expect(result).toEqual({ $variant: "Ok", value: 6 });
  });

  it("preserves recursive shape references, specializations and docs in host results", async () => {
    const graph = await program.run<{
      root: ShapeNode;
      definitions: { key: string; shape: ShapeNode }[];
    }>({ entryName: "graph" });
    const nodes = graph.root.fields.map((field) => field.shape);
    expect(graph.root.fields.map((field) => field.name)).toEqual([
      "numbers",
      "texts",
    ]);
    expect(nodes.map((node) => node.fields[0].shape.$variant)).toEqual([
      "I32Shape",
      "StringShape",
    ]);
    const refs = nodes.map((node) => node.fields[1].shape.key);
    expect(new Set(refs).size).toBe(2);
    for (const [i, key] of refs.entries()) {
      const outcome = await program.run({
        entryName: "resolve_in",
        args: [graph, key],
      });
      expect(outcome).toMatchObject({
        $variant: "Some",
        value: { key, shape: nodes[i] },
      });
    }
    expect(
      await program.run({ entryName: "resolve_in", args: [graph, "absent"] }),
    ).toEqual({ $variant: "None" });
    nodes.forEach((node, index) => {
      expect(node).toMatchObject({
        documentation: "A chain element.",
        fields: [
          { name: "item", optional: false, documentation: "Original value." },
          { name: "next", optional: true, shape: { $variant: "RefShape" } },
        ],
      });
      expect(
        graph.definitions.find(({ key }) => key === refs[index])?.shape,
      ).toEqual(node);
    });
  });

  it("converts host operation arguments and results and validates before entry", async () => {
    const requests: unknown[] = [];
    const exchange: EffectHandler = (control, value) => {
      requests.push(value);
      return control.tail({ ...value, sequence: -1n });
    };
    const send = (arg: unknown) =>
      program.run({
        entryName: "via_host",
        args: [arg],
        grants: [grant.handler("voyd.tests.data.exchange", exchange)],
      });
    const bad = {
      ...packet,
      items: [packet.items[0], { $variant: "Store", id: -1 }],
    };
    await expect(send(bad)).rejects.toMatchObject({
      name: "VoydDataError",
      category: "CustomDtoFailure",
      path: "$.items[1].id",
    });
    await expect(send({ ...packet, body: [0, 1] })).rejects.toMatchObject({
      name: "VoydDataError",
      category: "TypeMismatch",
      path: "$.body",
    });
    expect(requests).toEqual([]);
    expect(await send(packet)).toEqual({ ...packet, sequence: -1n });
    expect(requests).toEqual([packet]);
  });

  it("retains declaration order and docs for aliases through shared generic code", async () => {
    const shapes = await program.run<{ root: ShapeNode }[]>({
      entryName: "layouts",
    });
    const [forward, reverse, action, reversed, choice, pair] = shapes.map(
      (s) => s.root,
    );
    expect(forward).toMatchObject({
      name: "Forward",
      documentation: "Preserve forward order.",
      fields: [{ name: "x", documentation: "First X." }, { name: "y" }],
    });
    expect(reverse).toMatchObject({
      name: "Reverse",
      documentation: "Preserve reverse order.",
      fields: [{ name: "y", documentation: "First Y." }, { name: "x" }],
    });
    expect(action).toMatchObject({
      variants: [{ name: "Store" }, { name: "Stop" }],
    });
    expect(reversed).toMatchObject({
      variants: [{ name: "Stop" }, { name: "Store" }],
    });
    expect(choice).toMatchObject({
      $variant: "UnionShape",
      variants: [{ name: "Select", documentation: "The only choice." }],
    });
    const [a, b] = pair.fields.map(({ shape }) => shape.fields);
    expect(a[0].shape).toEqual(forward);
    expect(b[0].shape).toEqual(reverse);
    expect(a[1].shape.key).not.toBe(b[1].shape.key);
    expect(
      await program.run({
        entryName: "singleton",
        args: [{ $variant: "Select", index: 2 }],
      }),
    ).toEqual({ $variant: "Select", index: 3 });
  });

  it("uses the same custom representation in JS and MessagePack in both directions", async () => {
    expect(
      await program.run({ entryName: "via_msgpack", args: [packet] }),
    ).toEqual({ $variant: "Ok", value: packet });
    const id = await program.run<number>({ entryName: "stored" });
    expect(id).toBe(7);
    const encoded = await program.run<{ value: Uint8Array }>({
      entryName: "encoded",
    });
    expect(encoded.value).toEqual(Uint8Array.of(id));
    expect(
      await program.run({ entryName: "decoded", args: [encoded.value] }),
    ).toEqual({ $variant: "Ok", value: id });
    expect(
      await program.run({ entryName: "decoded", args: [Uint8Array.of(0)] }),
    ).toMatchObject({
      $variant: "Err",
      error: {
        path: "$",
        kind: { $variant: "CustomDtoFailure", cause: { code: "positive" } },
      },
    });
  });

  it("rejects an unsupported shape even behind an unselected alternative", async () => {
    expect(await program.run({ entryName: "hidden" })).toEqual({
      $variant: "None",
    });
  });

  it("uses the same custom representation for shapes and DataValue, and lets callback panics unwind", async () => {
    expect(await program.run({ entryName: "stored_shape" })).toMatchObject({
      root: { $variant: "I32Shape" },
    });
    expect(await program.run({ entryName: "stored_data" })).toEqual({
      $variant: "Ok",
      value: { $variant: "DataI32", value: 7 },
    });
    await expect(
      program.run({ entryName: "decoded", args: [Uint8Array.of(0xfe)] }),
    ).rejects.toMatchObject({ name: "VoydPanic", message: "callback panic" });
  });

  it("keeps user field names separate from tags and prototypes through all three transports", async () => {
    const value = {
      $variant: "Entry",
      value: { $variant: "user", ["__proto__"]: 9 },
    };
    expect(await program.run({ entryName: "quoted", args: [value] })).toEqual({
      $variant: "Ok",
      value,
    });
  });

  it("distinguishes a missing or non-string discriminator from a quoted variant name", async () => {
    const read = (value: object) =>
      program.run({ entryName: "read_escaped", args: [JSON.stringify(value)] });
    for (const [input, actual] of [
      [{}, "undefined"],
      [{ $variant: false }, "boolean"],
      [{ $variant: 1 }, "number"],
    ] as const) {
      expect(await read(input)).toMatchObject({
        $variant: "Err",
        error: { category: "InvalidVariant", path: "$", actual },
      });
    }
    for (const name of ["undefined", "object"]) {
      const value = { $variant: name };
      expect(await read(value)).toEqual({ $variant: "Ok", value });
    }
  });

  it("round-trips nested variants with optional fields, i64 and Bytes via DataValue", async () => {
    const value = {
      ...packet,
      sequence: -(1n << 63n),
      items: [...packet.items, { $variant: "Store", id: 4 }],
    };
    expect(await program.run({ entryName: "via_data", args: [value] })).toEqual(
      {
        $variant: "Ok",
        value,
      },
    );
  });

  it("checks MessagePack widths and keeps signed zero distinct from embedded bytes", async () => {
    const names = ["\ufeff", "ñ".repeat(20), "字".repeat(100)];
    const ints = [-32769, -129, -33, -32, 127, 128, 256, 65536];
    const signedZero = hex("cb 8000000000000000");
    const bytes = new Uint8Array(256);
    bytes.set(signedZero);
    const minI64 = -(1n << 63n);
    const maxI64 = (1n << 63n) - 1n;
    const prefix = Uint8Array.of(
      0x9a,
      0x93,
      ...hex("a3 efbbbf"),
      0xd9,
      40,
      ...utf8(names[1]),
      0xda,
      1,
      44,
      ...utf8(names[2]),
      0x99,
      ...hex("d2 ffff7fff d1 ff7f d0 df e0 7f cc 80 cd 0100 ce 00010000 00"),
    );
    const wire = (float: string, tag = 0xd3) =>
      Uint8Array.of(
        ...prefix,
        tag,
        ...hex("8000000000000000 cf 7fffffffffffffff c3 c2"),
        ...hex(float),
        ...signedZero,
        0xc5,
        1,
        0,
        ...bytes,
        0xc0,
      );
    const values = (float: number, integerZero = 0) => [
      names,
      [...ints, integerZero],
      minI64,
      maxI64,
      true,
      false,
      float,
      -0,
      bytes,
      undefined,
    ];
    const read = (message: Uint8Array) =>
      program.run({ entryName: "read_scalars", args: [message] });
    const full = wire("cb 400921fb54442d18");
    const padded = Uint8Array.of(0, ...full, 0);
    expect(await read(padded.subarray(1, -1))).toEqual({
      $variant: "Ok",
      value: values(Math.PI),
    });
    expect(await read(wire("ca 3fc00000"))).toEqual({
      $variant: "Ok",
      value: values(1.5),
    });
    // Same high bit as i64.min, but an unsigned tag. It cannot fit in i64.
    expect(await read(wire("ca 3fc00000", 0xcf))).toMatchObject({
      $variant: "Err",
      error: { category: "TypeMismatch", path: "$[2]" },
    });
    // i32 normalizes -0 while the f64 beside it keeps its sign bit.
    expect(
      await program.run({
        entryName: "write_scalars",
        args: [values(Math.PI, -0)],
      }),
    ).toEqual({
      $variant: "Ok",
      value: full,
    });
  });

  it("switches both MessagePack collection headers at 16 elements", async () => {
    for (const n of [15, 16]) {
      const indices = Array.from({ length: n }, (_, i) => i);
      const fields = Object.fromEntries(
        indices.map((i) => [String.fromCharCode(97 + i), i]),
      );
      const value = [fields, indices];
      const bytes = Uint8Array.of(
        0x92,
        ...(n === 15 ? [0x8f] : [0xde, 0, 16]),
        ...indices.flatMap((i) => [0xa1, 97 + i, i]),
        ...(n === 15 ? [0x9f] : [0xdc, 0, 16]),
        ...indices,
      );
      expect(
        await program.run({ entryName: "write_headers", args: [value] }),
      ).toEqual({
        $variant: "Ok",
        value: bytes,
      });
      expect(
        await program.run({ entryName: "read_headers", args: [bytes] }),
      ).toEqual({
        $variant: "Ok",
        value,
      });
    }
  });

  const payload = (bytes: Uint8Array, ignore = false) =>
    program.run({ entryName: "read_payload", args: [bytes, ignore] });

  it("reports the original nested path and applies the unknown-field policy selectively", async () => {
    // {items: [{id: 2, note: 1}]} with alternate types and duplicate keys.
    const message = (fields: string) =>
      Uint8Array.of(
        0x81,
        0xa5,
        ...utf8("items"),
        0x91,
        0x82,
        0xa2,
        ...utf8("id"),
        ...hex(fields),
      );
    const extra = message("02 a4 6e6f7465 01");
    expect(await payload(extra)).toMatchObject({
      $variant: "Err",
      error: { category: "UnknownField", path: "$.items[0].note" },
    });
    expect(await payload(extra, true)).toEqual({
      $variant: "Ok",
      value: { items: [{ id: 2 }] },
    });
    expect(await payload(message("c2 a4 6e6f7465 01"), true)).toMatchObject({
      $variant: "Err",
      error: { category: "TypeMismatch", path: "$.items[0].id" },
    });
    expect(await payload(message("00 a2 6964 01"), true)).toMatchObject({
      $variant: "Err",
      error: { category: "DuplicateField", path: "$.items[0].id" },
    });
  });

  it("rejects invalid MessagePack lengths, UTF-8, map keys, extensions and extra data", async () => {
    for (const [bytes, path] of [
      ["81 a1 6b a1 ff", "$.k"],
      ["dd ffffffff", "$[0]"],
      ["c6 ffffffff", "$"],
      ["81 01 02", "$"],
      ["d4 00 01", "$"],
      ["01 02", "$"],
    ] as const) {
      expect(await payload(hex(bytes)), bytes).toMatchObject({
        $variant: "Err",
        error: { category: "InvalidEncoding", path },
      });
    }
    expect(await payload(new Uint8Array(130).fill(0x91))).toMatchObject({
      $variant: "Err",
      error: { category: "LimitExceeded" },
    });
  });

  it("retains the sign of f32 and f64 zero through a nested MessagePack round trip", async () => {
    const sample = { sequence: 42, readings: [0, -0, 1.5], offset: -0 };
    expect(await program.run({ entryName: "sample", args: [sample] })).toEqual({
      $variant: "Ok",
      value: sample,
    });
  });

  it("consumes an array level before revisiting a recursive custom representation", async () => {
    const graph = await program.run<{
      root: { $variant: string; element: { key: string } };
      definitions: { key: string; shape: unknown }[];
    }>({ entryName: "branch_shape" });
    expect(graph.root).toMatchObject({
      $variant: "ArrayShape",
      element: { $variant: "RefShape" },
    });
    expect(graph.definitions).toMatchObject([
      { key: graph.root.element.key, shape: graph.root },
    ]);
    const tree = [[], [[]]];
    expect(await program.run({ entryName: "tree", args: [tree] })).toEqual({
      $variant: "Ok",
      value: tree,
    });
  });

  it("exposes recoverable errors with the original structural location", async () => {
    const field = (name: string, value: unknown) => ({ name, value });
    const seq = field("sequence", { $variant: "DataI64", value: 1n });
    const body = field("body", { $variant: "DataBytes", value: packet.body });
    const verify = (fields: unknown[]) =>
      program.run({
        entryName: "validate",
        args: [{ $variant: "DataObject", fields }],
      });
    const items = (name: string, fields: unknown[]) =>
      field("items", {
        $variant: "DataArray",
        values: [{ $variant: "DataVariant", name, fields }],
      });
    expect(await verify([seq, seq])).toMatchObject({
      $variant: "Err",
      error: { category: "DuplicateField", path: "$.sequence" },
    });
    expect(await verify([seq, body, items("Missing", [])])).toMatchObject({
      $variant: "Err",
      error: { category: "InvalidVariant", path: "$.items[0]" },
    });
    const wrong = field("id", { $variant: "DataString", value: "7" });
    expect(await verify([seq, body, items("Store", [wrong])])).toMatchObject({
      $variant: "Err",
      error: { category: "TypeMismatch", path: "$.items[0].id" },
    });
  });

  it("reports the same Unicode and quoted field paths on both sides of the host boundary", async () => {
    for (const [key, path] of [
      ["名𝟙", "$.名𝟙"],
      ["𝟙st", '$["𝟙st"]'],
      ['a."\n', '$["a.\\"\\n"]'],
    ]) {
      const input = { ...packet, [key]: true };
      const error = { category: "UnknownField", path };
      await expect(
        program.run({ entryName: "via_data", args: [input] }),
      ).rejects.toMatchObject(error);
      const text = JSON.stringify({ ...input, sequence: "0", body: "" });
      expect(
        await program.run({ entryName: "read_json", args: [text] }),
      ).toMatchObject({ $variant: "Err", error });
    }
  });

  it("uses the JSON wire policy for nested custom values, bytes and signed 64-bit integers", async () => {
    const encoded = await program.run<{ value: string }>({
      entryName: "write_json",
      args: [packet],
    });
    const parsed = JSON.parse(encoded.value);
    expect(parsed).toEqual({
      ...packet,
      sequence: String(packet.sequence),
      body: "AID/",
    });
    const read = (input: string) =>
      program.run({ entryName: "read_json", args: [input] });
    expect(await read(encoded.value)).toEqual({
      $variant: "Ok",
      value: packet,
    });
    expect(
      await read(
        JSON.stringify({
          ...parsed,
          body: "AP8=",
          sequence: "-9223372036854775808",
        }),
      ),
    ).toEqual({
      $variant: "Ok",
      value: { ...packet, sequence: -(1n << 63n), body: Uint8Array.of(0, 255) },
    });
    for (const [key, value] of [
      ["body", "AP9="], // Nonzero padding bits would silently decode as AP8=.
      ["body", "AP8"],
      ["sequence", "9223372036854775808"],
      ["sequence", "-9223372036854775809"],
    ] as const) {
      expect(
        await read(JSON.stringify({ ...parsed, [key]: value })),
      ).toMatchObject({
        $variant: "Err",
        error: { category: "TypeMismatch", path: `$.${key}` },
      });
    }
    parsed.items[1].id = 0;
    expect(await read(JSON.stringify(parsed))).toMatchObject({
      $variant: "Err",
      error: {
        $variant: "DecodeError",
        category: "CustomDtoFailure",
        path: "$.items[1].id",
      },
    });
  });
});
