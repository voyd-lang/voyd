import type { RequestCallback, ScalarSlot } from "@voyd-lang/js-host";
import type { Plan } from "@voyd-lang/js-host/data.js";
import { checkKeys, readJson, type RequestInput } from "./decoder.js";

type Output = { values: number[]; arrays: number[][]; keys: number };
type Read = (value: unknown, into: Output, offset: number) => boolean;

/** Only inspect fresh JSON.parse data. For each finite schema bind the
 * wire names to the compiler's lanes at registration. No dynamically
 * evaluated source, per-element path strings or intermediate branded DTOs. */
export function prepareScalarBody(callback: RequestCallback, body: Plan) {
  const { inputs, arrays } = callback;
  let numArrays = 0;
  let numScalars = 0;
  const read = bind(body, ["body"], inputs);
  if (
    !read ||
    numArrays !== arrays.length ||
    numScalars !== inputs.filter((slot) => slot.path[0] === "body").length
  )
    return;

  return async (input: RequestInput, values: number[]) => {
    const parsed = await readJson(input);
    if (!parsed) return;
    const out: Output = { values, arrays: new Array(arrays.length), keys: 0 };
    if (read(parsed.value, out, 0) && exactKeys(parsed.text, out.keys))
      return out.arrays;
    // Preserve normal error precedence, including duplicate keys in nested
    // objects and escaped names. The ordinary decoder consumes this value.
    checkKeys(parsed.text);
    input.parsedBody = parsed.value;
    return undefined;
  };

  function bind(
    plan: Plan,
    path: string[],
    slots: readonly ScalarSlot[],
  ): Read | undefined {
    if (plan.kind === "primitive") {
      const index = slots.findIndex(
        (slot) => slot.type === plan.scalar && samePath(slot.path, path),
      );
      if (index === -1) return;
      numScalars++;
      return scalar(slots[index].type, index);
    }
    if (plan.kind === "array" && slots === inputs) {
      const index = arrays.findIndex((slot) => samePath(slot.path, path));
      if (index === -1) return;
      const { fields } = arrays[index];
      const before = numScalars;
      const element = bind(plan.element, [], fields);
      if (!element || numScalars - before !== fields.length) return;
      numScalars = before;
      numArrays++;
      const width = fields.length;
      return (value, into) => {
        if (!Array.isArray(value)) return false;
        // Grow with validated rows. Multiplying the untrusted JSON length
        // by a wide schema up front can amplify a malformed body.
        const values: number[] = [];
        const rows = { values, arrays: into.arrays, keys: 0 };
        for (let i = 0; i < value.length; i++)
          if (!element(value[i], rows, i * width)) return false;
        into.arrays[index] = values;
        into.keys += rows.keys;
        return true;
      };
    }
    if (plan.kind !== "record") return;
    const members: { name: string; read: Read }[] = [];
    for (const field of plan.fields) {
      if (field.optional) return;
      const read = bind(field.type, [...path, field.name], slots);
      if (!read) return;
      members.push({ name: field.name, read });
    }
    return (value, into, offset) => {
      if (value === null || typeof value !== "object" || Array.isArray(value))
        return false;
      const record = value as Record<string, unknown>;
      for (const { name, read } of members)
        if (!Object.hasOwn(record, name) || !read(record[name], into, offset))
          return false;
      into.keys += members.length;
      return true;
    };
  }
}

function scalar(type: ScalarSlot["type"], index: number): Read {
  return (value, into, offset) => {
    if (type === "bool") {
      if (typeof value !== "boolean") return false;
      into.values[offset + index] = Number(value);
      return true;
    }
    if (typeof value !== "number") return false;
    if (type === "i32") {
      if ((value | 0) !== value) return false;
      into.values[offset + index] = value | 0;
      return true;
    }
    const n = type === "f32" ? Math.fround(value) : value;
    if (!Number.isFinite(n)) return false;
    into.values[offset + index] = n;
    return true;
  };
}

/** Every required own property above accounts for one distinct colon in
 * valid JSON. An unknown or repeated key necessarily adds at least one.
 * A literal colon in a key can only cause a conservative miss. */
function exactKeys(text: string, expected: number) {
  let start = 0;
  for (let i = 0; i < expected; i++) {
    const end = text.indexOf(":", start);
    if (end === -1) return false;
    start = end + 1;
  }
  return text.indexOf(":", start) === -1;
}

function samePath(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}
