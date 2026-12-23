import {
  createSdk,
  type CompileSuccessResult,
  type EffectHandler,
} from "@voyd-lang/sdk";
import { beforeAll, describe, expect, it } from "vitest";

// All of these paths cross a compiled function boundary. The host-only units
// separately exercise wire validation, malformed maps and graph preparation.
const source = `
use std::meta::{ Shape, shape_of }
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
    expect(JSON.parse(encoded.value)).toEqual({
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
    const invalid = encoded.value.replace('"id":7', '"id":0');
    expect(await read(invalid)).toMatchObject({
      $variant: "Err",
      error: {
        $variant: "DecodeError",
        category: "CustomDtoFailure",
        path: "$.items[1].id",
      },
    });
  });
});
