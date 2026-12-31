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
 * mapped call a type-correct target unique within the caller, then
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

export type Mark = {
  offset: number;
  file: string;
  line: number;
  column: number;
};
type Alias = Mark & { target: number };
type Owner = {
  index: number;
  calls: Map<number, Alias>;
  leaf?: Mark & { expression: number };
};
// Keep the source map's zero-based coordinates until attaching a mark.
export function locations(payload: Uint8Array, wasm: Uint8Array) {
  const { sources, mappings } = JSON.parse(inlineSourceMap(payload)) as {
    sources: string[];
    mappings: string;
  };
  const points = new Map<number, Mark>();
  // Calls identify stack frames. A constant or local.get can also be the
  // entire result of a leaf function. Conversions can share an offset.
  for (const entry of decode(mappings)[0] ?? []) {
    if (entry.length < 4) continue;
    const [offset, file, line, column] = entry;
    const op = wasm[offset]!;
    if (op !== 0x10 && op !== 0x12 && leafExpression(op) === undefined)
      continue;
    points.set(offset, {
      offset,
      file: sources[file!]!,
      line: line!,
      column: column!,
    });
  }
  return [...points.values()];
}

function leafExpression(op: number) {
  if (op === 0x20) return binaryen.LocalGetId;
  if (op >= 0x41 && op <= 0x44) return binaryen.ConstId;
  return undefined;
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
  // The reader does not move expressions between functions. Reuse a
  // signature's nth stub in each caller and keep the real target and
  // location with that caller, even for repeated and nested calls.
  const pools = new Map<number, number[]>();
  const owners: Owner[] = [];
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
      const owner: Owner = { index: first - count + i, calls: new Map() };
      owners.push(owner);
      const used = new Map<number, number>();
      const parts: Uint8Array[] = [];
      while (next < marks.length && marks[next]!.offset < end) {
        const point = marks[next++]!;
        if (point.offset < input.offset)
          throw new Error("Invalid Voyd call location");
        const expression = leafExpression(wasm[point.offset]!);
        if (expression !== undefined) {
          owner.leaf = { ...point, expression };
          continue;
        }
        const prefix = wasm.subarray(input.offset, point.offset + 1);
        input.offset = point.offset + 1;
        const target = input.u32();
        const signature = signatures[target];
        if (signature === undefined)
          throw new Error("Unknown Voyd call target");
        const pool = pools.get(signature) ?? [];
        if (pool.length === 0) pools.set(signature, pool);
        const slot = used.get(signature) ?? 0;
        used.set(signature, slot + 1);
        if (slot === pool.length) {
          pool.push(first + extra.length);
          extra.push(u32(signature));
        }
        const alias = pool[slot]!;
        owner.calls.set(alias, { ...point, target });
        parts.push(prefix, u32(alias));
      }
      parts.push(wasm.subarray(input.offset, end));
      bodies.push(blob(concat(parts)));
    }
    input.offset = end;
  }
  if (next !== marks.length) throw new Error("Voyd call location outside code");
  const length = u32(count + extra.length);
  functions.bytes = section(3, [
    length,
    functions.payload.subarray(signaturesStart),
    ...extra,
  ]);
  // A body containing just unreachable satisfies every result signature.
  const stub = Uint8Array.of(3, 0, 0, 11);
  code.bytes = section(10, [length, ...bodies, ...extra.map(() => stub)]);
  return { first, owners, count: extra.length };
}

// The JS binding exposes these accessors but omits their declarations.
// Avoid constructing a full function/expression description for every
// stub, call and block in the program.
type Access = (ref: number) => number;
const api = binaryen as typeof binaryen & {
  Function: { getName(ref: number): string; getBody: Access };
  Call: {
    getTarget(ref: number): string;
    setTarget(ref: number, name: string): void;
    getNumOperands: Access;
    getOperandAt(ref: number, index: number): number;
  };
  Block: {
    getNumChildren: Access;
    getChildAt(ref: number, index: number): number;
  };
  LocalSet: { getValue: Access };
  Binary: { getLeft: Access; getRight: Access };
  Unary: { getValue: Access };
  If: { getCondition: Access; getIfTrue: Access; getIfFalse: Access };
};

function attach(
  mod: binaryen.Module,
  { first, owners, count }: ReturnType<typeof tagCalls>,
) {
  const files = new Map<string, number>();
  function locate(fn: number, expr: number, { file, line, column }: Mark) {
    if (!files.has(file)) files.set(file, debugFile(mod, file));
    mod.setDebugLocation(fn, expr, files.get(file)!, line + 1, column);
  }
  const stubs = new Map<string, number>();
  const names = new Map<number, string>();
  const name = (index: number) => {
    const known = names.get(index);
    if (known !== undefined) return known;
    const value = api.Function.getName(mod.getFunctionByIndex(index));
    names.set(index, value);
    return value;
  };
  for (let i = first; i < first + count; i++) stubs.set(name(i), i);
  for (const { index, calls, leaf } of owners) {
    const fn = mod.getFunctionByIndex(index);
    const body = api.Function.getBody(fn);
    // No call substitution is necessary when the body is one expression.
    if (leaf && binaryen.getExpressionId(body) === leaf.expression)
      locate(fn, body, leaf);
    const pending = [body];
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
      if (id === binaryen.CallId) {
        const stub = stubs.get(api.Call.getTarget(expr));
        if (stub !== undefined) {
          const alias = calls.get(stub);
          if (!alias) throw new Error("Unexpected Voyd source-map target");
          api.Call.setTarget(expr, name(alias.target));
          locate(fn, expr, alias);
        }
        for (let i = 0, n = api.Call.getNumOperands(expr); i < n; i++)
          pending.push(api.Call.getOperandAt(expr, i));
      } else if (id === binaryen.BlockId) {
        for (let i = 0, n = api.Block.getNumChildren(expr); i < n; i++)
          pending.push(api.Block.getChildAt(expr, i));
      } else if (id === binaryen.LocalSetId) {
        pending.push(api.LocalSet.getValue(expr));
      } else if (id === binaryen.BinaryId) {
        pending.push(api.Binary.getLeft(expr), api.Binary.getRight(expr));
      } else if (id === binaryen.UnaryId) {
        pending.push(api.Unary.getValue(expr));
      } else if (id === binaryen.IfId) {
        pending.push(
          api.If.getCondition(expr),
          api.If.getIfTrue(expr),
          api.If.getIfFalse(expr),
        );
      } else {
        children(binaryen.getExpressionInfo(expr), pending);
      }
    }
  }
  return stubs.keys();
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
  for (const key of Object.keys(info)) {
    if (
      !childFields.has(key) &&
      !(
        key === "index" &&
        (info.id === binaryen.ArrayGetId || info.id === binaryen.ArraySetId)
      )
    )
      continue;
    const value: unknown = info[key as keyof typeof info];
    if (typeof value === "number") stack.push(value);
    else if (Array.isArray(value)) stack.push(...value);
  }
}
