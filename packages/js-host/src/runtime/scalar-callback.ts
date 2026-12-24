import type { ScalarCallback, ScalarSlot } from "../contract.js";
import { checkCancelled } from "./task.js";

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
) {
  const types = inputs.map((slot) => slot.type);
  return (values: readonly number[]) => {
    if (values.length !== types.length)
      throw new TypeError(
        `Expected ${types.length} scalar arguments, got ${values.length}`,
      );
    // A host array can have getters or a custom iterator. Pass only the
    // primitive numbers we checked, without reading any argument twice.
    const args = new Array<unknown>(types.length + 1);
    args[0] = captures;
    for (let i = 0; i < types.length; i++) {
      const value = values[i]!;
      if (!valid(types[i]!, value))
        throw new TypeError(`Expected ${types[i]} at scalar argument ${i}`);
      args[i + 1] = value;
    }
    return args;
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
