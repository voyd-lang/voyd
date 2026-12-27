import type { RequestCallback, ScalarSlot } from "@voyd-lang/js-host";
import type { Plan } from "@voyd-lang/js-host/data.js";
import { CompactJson } from "./compact-json.js";
import {
  checkKeys,
  readJsonText,
  parseJson,
  type BodyInput,
} from "./request.js";

type Output = { values: number[]; arrays: number[][]; keys: number };
type Read = (value: unknown, into: Output, offset: number) => boolean;

/** Bind the wire names to scalar slots once. Accept compact bodies directly.
 * For other spellings, inspect only fresh JSON.parse data. Neither reader
 * runs any user code or builds an intermediate branded DTO. */
export function prepareScalarBody(callback: RequestCallback, body: Plan) {
  const { inputs, arrays } = callback;
  let numArrays = 0;
  let numScalars = 0;
  const compact = new CompactJson();
  const read = bind({ plan: body, path: ["body"], slots: inputs, compact });
  if (
    !read ||
    numArrays !== arrays.length ||
    numScalars !== inputs.filter((slot) => slot.path[0] === "body").length
  )
    return;

  return async (input: BodyInput, values: number[]) => {
    const text = await readJsonText(input);
    if (text === undefined) return;
    const out: Output = { values, arrays: new Array(arrays.length), keys: 0 };
    if (compact.read(text, values, out.arrays)) return out.arrays;
    const value = parseJson(text);
    if (read(value, out, 0) && exactKeys(text, out.keys)) return out.arrays;
    // Preserve normal error precedence, including duplicate keys in nested
    // objects and escaped names. The ordinary decoder consumes this value.
    checkKeys(text);
    input.parsedBody = value;
    return undefined;
  };

  function bind({
    plan,
    path,
    slots,
    compact,
  }: {
    plan: Plan;
    path: string[];
    slots: readonly ScalarSlot[];
    compact: CompactJson;
  }): Read | undefined {
    if (plan.kind === "primitive") {
      const index = slots.findIndex(
        (slot) => slot.type === plan.scalar && samePath(slot.path, path),
      );
      if (index === -1) return;
      numScalars++;
      compact.scalar(slots[index].type, index);
      return scalar(slots[index].type, index);
    }
    if (plan.kind === "array" && slots === inputs) {
      const index = arrays.findIndex((slot) => samePath(slot.path, path));
      if (index === -1) return;
      const { fields } = arrays[index];
      const before = numScalars;
      const row = new CompactJson();
      const element = bind({
        plan: plan.element,
        path: [],
        slots: fields,
        compact: row,
      });
      if (!element || numScalars - before !== fields.length) return;
      numScalars = before;
      numArrays++;
      const width = fields.length;
      compact.array(row, index, width);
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
    compact.text("{");
    for (const field of plan.fields) {
      if (field.optional) return;
      compact.text(
        (members.length ? "," : "") + JSON.stringify(field.name) + ":",
      );
      const read = bind({
        plan: field.type,
        path: [...path, field.name],
        slots,
        compact,
      });
      if (!read) return;
      members.push({ name: field.name, read });
    }
    compact.text("}");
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
