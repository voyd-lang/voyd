import type { ArraySlot, ScalarCallback, ScalarSlot } from "../contract.js";
import { checkCancelled } from "./cancellation.js";

/** Validate before Wasm can silently coerce JS numbers or truncate integers.
 * Multi-value Wasm returns an array, a single native result returns a number. */
export function bindScalarCallback({
  entry,
  inputs,
  results,
  captures,
  signal,
  onTrap,
}: Omit<ScalarCallback, "invoke"> & {
  entry: CallableFunction;
  captures: unknown;
  signal: AbortSignal;
  onTrap: (error: unknown) => unknown;
}): ScalarCallback {
  const prepare = prepareArguments(inputs, captures);
  const single = results.length === 1;
  return {
    inputs,
    results,
    invoke(values) {
      checkCancelled(signal);
      const args = prepare(values);
      checkCancelled(signal);
      try {
        const result = Reflect.apply(entry, undefined, args);
        return single ? [result] : result;
      } catch (error) {
        throw onTrap(error);
      }
    },
  };
}

export function prepareArguments(
  inputs: readonly ScalarSlot[],
  captures: unknown,
  writers: readonly ((values: readonly number[]) => unknown)[] = [],
) {
  const types = inputs.map((slot) => slot.type);
  return (
    values: readonly number[],
    arrays?: readonly (readonly number[])[],
  ) => {
    if (values.length !== types.length)
      throw new TypeError(
        `Expected ${types.length} scalar arguments, got ${values.length}`,
      );
    // A host array can have getters or a custom iterator. Pass only the
    // primitive numbers we checked, without reading any argument twice.
    if ((arrays?.length ?? 0) !== writers.length)
      throw new TypeError(`Expected ${writers.length} array arguments`);
    const args = new Array<unknown>(types.length + 1 + writers.length);
    args[0] = captures;
    for (let i = 0; i < types.length; i++) {
      const value = values[i]!;
      if (!valid(types[i]!, value))
        throw new TypeError(`Expected ${types[i]} at scalar argument ${i}`);
      args[i + 1] = value;
    }
    for (let i = 0; i < writers.length; i++)
      args[types.length + 1 + i] = writers[i](arrays![i]);
    return args;
  };
}

/** Bind a typed row initializer once per array parameter. No mutable vector
 * or untrusted element value is exposed to other host code. */
export function prepareArrayWriter(
  slot: ArraySlot,
  {
    store,
    batch,
    allocate,
  }: {
    store: CallableFunction;
    batch?: CallableFunction;
    allocate: (length: number) => unknown;
  },
) {
  const types = slot.fields.map((field) => field.type);
  const width = types.length;
  return (values: readonly number[]) => {
    const count = values.length / width;
    if (!Number.isInteger(count) || count < 0 || count > 0x7fffffff)
      throw new TypeError(`Expected complete rows of ${width} scalar fields`);
    const vector = allocate(count);
    const args = new Array<unknown>(2 + width * (batch && count >= 4 ? 4 : 1));
    args[0] = vector;
    for (let i = 0, offset = 0; i < count; ) {
      const four = batch && count - i >= 4;
      const end = i + (four ? 4 : 1);
      args[1] = i;
      let next = 2;
      for (; i < end; i++) {
        for (let j = 0; j < width; j++) {
          const value = values[offset++]!;
          if (!valid(types[j]!, value))
            throw new TypeError(`Expected ${types[j]} at row ${i}, field ${j}`);
          args[next++] = value;
        }
      }
      args.length = next;
      Reflect.apply(four ? batch : store, undefined, args);
    }
    return vector;
  };
}

function valid(type: ScalarSlot["type"], value: number) {
  switch (type) {
    case "bool":
      return value === 0 || value === 1;
    case "i32":
      return (
        Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
      );
    case "f32":
      return Number.isFinite(value) && Number.isFinite(Math.fround(value));
    case "f64":
      return Number.isFinite(value);
  }
}
