import { WasmReader } from "@voyd-lang/lib/wasm-sections.js";
import type { SelfHostedDeclaration } from "./types.js";

export type DeclarationIndex = { strings: string[]; rows: Uint8Array };

/** Each row from declaration_index.voyd consumes seven checked strings
 * and six unsigned integers. Keep the public record's field order. */
export function unpackDeclarations({ strings, rows }: DeclarationIndex) {
  const input = new WasmReader(rows);
  const location = (file: string) => {
    const start = input.u32();
    const end = input.u32();
    if (start > end || end > 0x7fff_ffff)
      throw new Error("Invalid declaration span");
    return { file, start, end };
  };
  const flag = () => {
    const value = input.u32();
    if (value > 1) throw new Error("Invalid declaration flag");
    return value === 1;
  };
  if (strings.length % 7 !== 0)
    throw new Error("Incomplete declaration strings");
  const result = new Array<SelfHostedDeclaration>(strings.length / 7);
  for (let i = 0; i < result.length; i++) {
    const base = i * 7;
    result[i] = {
      module: strings[base]!,
      name: strings[base + 1]!,
      owner: strings[base + 2]!,
      kind: strings[base + 3]!,
      span: location(strings[base + 4]!),
      name_span: location(strings[base + 5]!),
      visible: flag(),
      hidden: flag(),
      doc: strings[base + 6]!,
    };
  }
  if (input.offset !== rows.length)
    throw new Error("Trailing declaration data");
  return result;
}
