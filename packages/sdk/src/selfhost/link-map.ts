import { decode } from "@jridgewell/sourcemap-codec";
import binaryen from "binaryen";
import {
  WasmReader,
  wasmSections,
  type WasmSection,
  blob,
  section,
  u32,
  concat,
  inlineSourceMap,
  debugFile,
  emitWithSections,
} from "@voyd-lang/lib/wasm-sections.js";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";

/** Binaryen JS reads a module without its input source map. Give each
 * mapped call a distinct, type-correct target while reading it, then
 * restore the real target and attach its location to the expression.
 * This survives stack-to-tree reordering and discarded unreachable code.
 * The temporary functions are never instantiated or exported. */
export function readLinkedModule(wasm: Uint8Array) {
  const sections = wasmSections(wasm);
  const pending = sections.find((s) => s.name === "sourceMappingURL");
  const data = sections.filter((s) => s.id !== 0 || s.name === "name");
  const custom = sections
    .filter((s) => s.id === 0 && s.name !== "name" && s !== pending)
    .map((s) => s.bytes);
  const marks = pending ? locations(pending.payload, wasm) : [];
  const aliases = marks.length ? tagCalls({ wasm, data, marks }) : undefined;
  const mod = binaryen.readBinary(
    concat([wasm.subarray(0, 8), ...data.map((s) => s.bytes)]),
  );
  try {
    mod.setFeatures(VOYD_BINARYEN_FEATURES);
    const temporary = aliases ? attach(mod, aliases) : [];
    mod.runPasses(["remove-unused-module-elements"]);
    // Fail closed if a new Wasm expression hides a call from the walker.
    // No temporary target may survive in any reachable body.
    for (const name of temporary) {
      if (mod.getFunction(name))
        throw new Error("Unresolved Voyd source-map target " + name);
    }
    return {
      mod,
      emit: () => emitWithSections(mod, custom, !!aliases),
    };
  } catch (error) {
    mod.dispose();
    throw error;
  }
}

type Mark = { offset: number; file: string; line: number; column: number };
type Alias = Mark & { target: number };
function locations(payload: Uint8Array, wasm: Uint8Array) {
  const { sources, mappings } = JSON.parse(inlineSourceMap(payload)) as {
    sources: string[];
    mappings: string;
  };
  const points = new Map<number, Mark>();
  // Only calls (including calls to the checked arithmetic panic helper)
  // can appear as Voyd frames. A zero-width conversion may share an offset.
  for (const entry of decode(mappings)[0] ?? []) {
    if (entry.length < 4) continue;
    const [offset, file, line, column] = entry;
    if (wasm[offset] !== 0x10 && wasm[offset] !== 0x12) continue;
    points.set(offset, {
      offset,
      file: sources[file!]!,
      line: line! + 1,
      column: column!,
    });
  }
  return [...points.values()];
}

function tagCalls({
  wasm,
  data,
  marks,
}: {
  wasm: Uint8Array;
  data: WasmSection[];
  marks: Mark[];
}) {
  const code = data.find((s) => s.id === 10);
  const functions = data.find((s) => s.id === 3);
  if (!code || !functions)
    throw new Error("Missing Voyd code or function section");
  const signatures: number[] = [];
  const imports = data.find((s) => s.id === 2);
  if (imports) {
    const input = new WasmReader(imports.payload);
    for (let i = input.u32(); i > 0; i--) {
      input.string();
      input.string();
      if (input.u32() !== 0) throw new Error("Expected a Voyd function import");
      signatures.push(input.u32());
    }
  }
  const declarations = new WasmReader(functions.payload);
  const defined = declarations.u32();
  const signaturesStart = declarations.offset;
  for (let i = 0; i < defined; i++) signatures.push(declarations.u32());

  const first = signatures.length;
  const aliases: Alias[] = [];
  const owners: number[] = [];
  const extra: Uint8Array[] = [];
  const bodies: Uint8Array[] = [];
  const input = new WasmReader(wasm, code.payload.byteOffset - wasm.byteOffset);
  const count = input.u32();
  if (count !== defined) throw new Error("Inconsistent Voyd function count");
  let next = 0;
  for (let i = 0; i < count; i++) {
    const start = input.offset;
    const size = input.u32();
    const end = input.offset + size;
    if (next === marks.length || marks[next]!.offset >= end) {
      bodies.push(wasm.subarray(start, end));
    } else {
      owners.push(first - count + i);
      const parts: Uint8Array[] = [];
      while (next < marks.length && marks[next]!.offset < end) {
        const point = marks[next++]!;
        if (point.offset < input.offset)
          throw new Error("Invalid Voyd call location");
        parts.push(
          wasm.subarray(input.offset, point.offset + 1),
          u32(first + aliases.length),
        );
        input.offset = point.offset + 1;
        const target = input.u32();
        aliases.push({ ...point, target });
        const signature = signatures[target];
        if (signature === undefined)
          throw new Error("Unknown Voyd call target");
        extra.push(u32(signature));
      }
      parts.push(wasm.subarray(input.offset, end));
      bodies.push(blob(concat(parts)));
    }
    input.offset = end;
  }
  if (next !== marks.length) throw new Error("Voyd call location outside code");
  const length = u32(count + aliases.length);
  functions.bytes = section(3, [
    length,
    functions.payload.subarray(signaturesStart),
    ...extra,
  ]);
  // A body containing just unreachable satisfies every result signature.
  const stub = Uint8Array.of(3, 0, 0, 11);
  code.bytes = section(10, [length, ...bodies, ...aliases.map(() => stub)]);
  return { first, owners, aliases };
}

function attach(
  mod: binaryen.Module,
  { first, owners, aliases }: ReturnType<typeof tagCalls>,
) {
  const files = new Map<string, number>();
  const calls = new Map<string, Alias>();
  const names = new Map<number, string>();
  const name = (index: number) => {
    const known = names.get(index);
    if (known !== undefined) return known;
    const value = binaryen.getFunctionInfo(mod.getFunctionByIndex(index)).name;
    names.set(index, value);
    return value;
  };
  aliases.forEach((alias, i) => calls.set(name(first + i), alias));
  for (const index of owners) {
    const fn = mod.getFunctionByIndex(index);
    const pending = [binaryen.getFunctionInfo(fn).body];
    while (pending.length) {
      const expr = pending.pop()!;
      if (!expr) continue;
      const id = binaryen.getExpressionId(expr);
      if (
        id === binaryen.ConstId ||
        id === binaryen.UnreachableId ||
        id === binaryen.RefNullId ||
        id === binaryen.NopId ||
        id === binaryen.LocalGetId
      )
        continue;
      const info = binaryen.getExpressionInfo(expr);
      if (info.id === binaryen.CallId) {
        const alias = calls.get((info as binaryen.CallInfo).target);
        if (alias) {
          const { file, line, column } = alias;
          // The JS binding exposes the call mutator but omits it from its declarations.
          const api = binaryen as typeof binaryen & {
            Call: { setTarget(expr: number, name: string): void };
          };
          api.Call.setTarget(expr, name(alias.target));
          if (!files.has(file)) files.set(file, debugFile(mod, file));
          mod.setDebugLocation(fn, expr, files.get(file)!, line, column);
        }
      }
      children(info, pending);
    }
  }
  return calls.keys();
}

// Only expression-bearing fields from the Voyd Wasm subset. Never treat
// constants, local indices, heap types or operator codes as expression refs.
const childFields = new Set([
  "children",
  "condition",
  "ifTrue",
  "ifFalse",
  "body",
  "value",
  "operands",
  "left",
  "right",
  "tuple",
  "ref",
  "values",
  "size",
  "init",
  "destRef",
  "destIndex",
  "srcRef",
  "srcIndex",
  "length",
  "target",
]);
function children(info: binaryen.ExpressionInfo, stack: number[]) {
  for (const [key, value] of Object.entries(info)) {
    if (
      !childFields.has(key) &&
      !(
        key === "index" &&
        (info.id === binaryen.ArrayGetId || info.id === binaryen.ArraySetId)
      )
    )
      continue;
    if (typeof value === "number") stack.push(value);
    else if (Array.isArray(value)) stack.push(...value);
  }
}
