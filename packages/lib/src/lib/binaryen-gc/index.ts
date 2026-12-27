import binaryen from "binaryen";

type Expr = binaryen.ExpressionRef;
type Type = binaryen.Type;

export type FixedArray = {
  type: Type;
  create(values: Expr[], reserveLocal: (type: Type) => number): Expr;
  get(ref: Expr, index: Expr): Expr;
  length(ref: Expr): Expr;
};

/** Keep the heap type required by array.new_fixed private. All signatures
 * and locals use the corresponding nullable reference type. */
export function defineFixedArray(
  module: binaryen.Module,
  element: Type,
  name: string,
): FixedArray {
  const api = binaryen as typeof binaryen & GcApi;
  const mod = module as binaryen.Module & GcModule;
  const builder = new api.TypeBuilder(1);
  builder.setArrayType(0, element, api.notPacked, true);
  const [heap] = builder.buildAndDispose();
  mod.setTypeName(heap, name);
  const type = api.getTypeFromHeapType(heap, true);
  return {
    type,
    create(values, reserveLocal) {
      if (values.length <= maxFixedLength)
        return mod.array.new_fixed(heap, values);
      // Engines limit array.new_fixed to 10,000 operands. Build larger
      // arrays in source order, with one local live across nested calls.
      const slot = reserveLocal(type);
      const result = () => mod.local.get(slot, type);
      const size = mod.i32.const(values.length);
      const init = mod.local.set(slot, mod.array.new_default(heap, size));
      const chunks = Array.from(
        { length: Math.ceil(values.length / maxFixedLength) },
        (_, i) => {
          const start = i * maxFixedLength;
          const part = values.slice(start, start + maxFixedLength);
          return mod.array.copy(
            result(),
            mod.i32.const(start),
            mod.array.new_fixed(heap, part),
            mod.i32.const(0),
            mod.i32.const(part.length),
          );
        },
      );
      return mod.block(null, [init, ...chunks, result()], type);
    },
    get: (ref, index) => mod.array.get(ref, index, element, false),
    length: (ref) => mod.array.len(ref),
  };
}

const maxFixedLength = 10_000;

// Binaryen 125 exposes these JavaScript APIs but omits them from index.d.ts.
// Keep the declaration gap local, without reaching into Emscripten memory.
type GcApi = {
  notPacked: number;
  TypeBuilder: new (size: number) => {
    setArrayType(
      index: number,
      element: Type,
      packed: number,
      mutable: boolean,
    ): void;
    buildAndDispose(): [number];
  };
  getTypeFromHeapType(heap: number, nullable: boolean): Type;
};

type GcModule = {
  setTypeName(heap: number, name: string): void;
  array: {
    new_default(heap: number, size: Expr): Expr;
    new_fixed(heap: number, values: Expr[]): Expr;
    copy(
      dest: Expr,
      destIndex: Expr,
      source: Expr,
      sourceIndex: Expr,
      length: Expr,
    ): Expr;
    get(ref: Expr, index: Expr, type: Type, signed: boolean): Expr;
    len(ref: Expr): Expr;
  };
};
