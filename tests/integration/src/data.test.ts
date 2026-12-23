import {
  createSdk,
  type CompileSuccessResult,
  type EffectHandler,
} from "@voyd-lang/sdk";
import { defineVoydPackageAdapter } from "@voyd-lang/sdk/js-host";
import { beforeAll, describe, expect, it } from "vitest";

// All of these paths cross a compiled function boundary. The host-only units
// separately exercise wire validation, malformed maps and graph preparation.
const source = `
use std::meta::{ Shape, ShapeDefinition, shape_of }
use std::data::{ CustomDto, CustomDtoError, DecodeError, DataValue }
use std::data::decode as decode_data
use std::msgpack::{ encode, decode }
use std::json

/// A chain element.
pub object Node<T> {
  /// Original value.
  pub item: T,
  pub next?: Node<T>
}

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

pub object Identifier { raw: i32 }

impl CustomDto<Identifier, i32> for Identifier
  fn write(value: Identifier) -> i32
    value.raw + 1

  fn read(value: i32) -> Result<Identifier, CustomDtoError>
    if value <= 0:
      Err { error: CustomDtoError { code: "positive", message: "must be positive" } }
    else:
      Ok { value: Identifier { raw: value - 1 } }

pub union Action
  Store { id: Identifier, label?: String }
  Stop

@external(id: "tests:data/order@1")
pub fn choose(rows: Array<Reverse>, action: Action) -> Reverse

pub object Packet {
  pub sequence: i64,
  pub body: Bytes,
  pub items: Array<Action>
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

pub object Branch { children: Array<Branch> }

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

const sdk = createSdk();
describe.each([false, true])("data through Wasm (optimize=%s)", (optimize) => {
  let program: CompileSuccessResult;
  beforeAll(async () => {
    const result = await sdk.compile({ source, optimize });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    program = result;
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
    expect(program.external.functions).toEqual(adapter.contract.functions);
    const rows = [
      { y: 2, x: 1 },
      { y: 4, x: 3 },
    ];
    expect(
      await program.run({
        entryName: "choose",
        args: [rows, { $variant: "Store", id: 1 }],
        adapters: [adapter],
      }),
    ).toEqual(rows[1]);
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
        handlers: { "voyd.tests.data.exchange": exchange },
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
