import { expect, it } from "vitest";
import { u32, WasmReader } from "../wasm-sections.js";

it("reads consecutive unsigned LEB128 values through bit 31", () => {
  const values = [0, 127, 128, 16_384, 0x7fff_ffff, 0x8000_0000, 0xffff_ffff];
  const bytes = Uint8Array.from(values.flatMap((n) => [...u32(n)]));
  const reader = new WasmReader(bytes);
  expect(values.map(() => reader.u32())).toEqual(values);
  expect(reader.offset).toBe(bytes.length);
});

it("allows padding within five bytes and rejects overflow or truncation", () => {
  const read = (...bytes: number[]) =>
    new WasmReader(Uint8Array.from(bytes)).u32();
  expect(read(129, 128, 128, 128, 0)).toBe(1);
  expect(() => read(128, 128, 128, 128, 16)).toThrow("Invalid Wasm u32");
  expect(() => read(128, 128, 128, 128, 128, 0)).toThrow("Invalid Wasm u32");
  expect(() => read(128)).toThrow("Invalid Wasm u32");
});
