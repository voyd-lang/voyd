import { objectFields } from "./base.js";
import { Kind, type Names } from "./contract.js";
import type { RecordLayout } from "./record-layouts.js";

/** The type, kind and shared flag stay in their ordinary $Obj positions.
 * Wasm canonicalizes equivalent struct definitions. An explicit layout id
 * distinguishes records with different field names or scalar tags. */
export function typedRecords(r: Names): string {
  const layouts = r.layouts.all;
  if (!layouts.length && !r.relocatable) return "";
  return `
    (type $TypedRecord (sub $Obj (struct ${header})))
    (func $record.layout (param $v eqref) (result i32)
      (if (result i32) (ref.test (ref $TypedRecord) (local.get $v))
        (then (struct.get $TypedRecord $layout (ref.cast (ref $TypedRecord) (local.get $v))))
        (else (i32.const -1))))

    ${dispatch(layouts, "project", "eqref i32")}
    ${r.relocatable || r.layouts.hasLenses ? dispatch(layouts, "update", "eqref i32 eqref") : ""}
    ${layouts.map((layout) => definition(r, layout)).join("")}
  `;
}

function dispatch(
  layouts: readonly RecordLayout[],
  operation: "project" | "update",
  params: string,
) {
  const entries = layouts.length
    ? `(elem (table $record.${operation}s) (i32.const 0) func
      ${layouts.map(({ index }) => `$record.${operation}.${index}`).join(" ")})`
    : "";
  return `
    (type $record.${operation} (func (param ${params}) (result eqref)))
    (table $record.${operation}s ${layouts.length} funcref)
    ${entries}`;
}

// Positive tokens project individual fields. Only generic ABI readers and
// snapshot traversal need vectors. Snapshot vectors exclude numeric slots.
const vectors = { keys: -1, values: -2, references: -3 };
const header = `${objectFields} (field $layout i32)`;

export function projectRecord(r: Names, mode: keyof typeof vectors | "field") {
  if (!r.relocatable && !r.layouts.all.length) return "";
  const selector =
    mode === "field" ? "(local.get $name)" : `(i32.const ${vectors[mode]})`;
  return `
    (if (ref.test (ref $TypedRecord) (local.get $v))
      (then (return_call_indirect $record.projects (type $record.project)
        (local.get $v) ${selector} (call $record.layout (local.get $v)))))`;
}

export function updateRecord(r: Names) {
  if (!r.relocatable && (!r.layouts.hasLenses || !r.layouts.all.length))
    return "";
  return `
    (if (ref.test (ref $TypedRecord) (local.get $old))
      (then (return_call_indirect $record.updates (type $record.update)
        (local.get $old) (local.get $key) (local.get $v)
        (call $record.layout (local.get $old)))))`;
}

function definition(r: Names, layout: RecordLayout) {
  const { type, slots, index } = layout;
  const name = `$Record.${index}`;
  const fields = slots.map(({ name: key, storage, reader }, i) => {
    const native = storage === "bool" ? "i32" : storage;
    const get = `(struct.get ${name} $f${i} (ref.cast (ref ${name}) (local.get $v)))`;
    const token = `(i32.const ${r.id(key)})`;
    const reference = storage === "eqref";
    const boxed = reference ? get : `(call $box.${storage} ${get})`;
    const unbox = (expr: string) =>
      reference ? expr : `(call $unbox.${storage} ${expr})`;
    const fallback = `(call $field (local.get $v) ${token})`;
    // A successful cast gives both loads the same concrete reference. The
    // layout id still guards against other orders with identical Wasm fields.
    const read = reader
      ? `
      (func $${reader} (param $v eqref) (result ${native})
        (local $record (ref ${name}))
        (block $miss
          (local.set $record (block $hit (result (ref ${name}))
            (drop (br_on_cast $hit eqref (ref ${name}) (local.get $v)))
            (br $miss)))
          (if (i32.eq (struct.get ${name} $layout (local.get $record)) (i32.const ${index}))
            (then (return (struct.get ${name} $f${i} (local.get $record))))))
        ${unbox(fallback)})`
      : "";
    const update = `
        (if (result ${native}) (i32.eq (local.get $key) ${token})
          (then (local.set $matched (i32.const 1))
            ${unbox("(local.get $item)")})
          (else ${get}))`;
    return { native, token, reference, boxed, read, update };
  });
  const updates = fields.map((f) => f.update);
  const keys = fields.map((f) => `(call $box.i32 ${f.token})`);
  const values = fields.map((f) => f.boxed);
  const refs = fields.filter((f) => f.reference).map((f) => f.boxed);
  // A record containing only immutable references (e.g. text) needs no
  // traversal vector or pending snapshot frame, even in a generic store.
  const shared = !refs.length || r.layouts.immutable(type);
  return `
    (type ${name} (sub final $TypedRecord (struct ${header}
      ${fields.map((f, i) => `(field $f${i} ${f.native})`).join(" ")})))
    (func $${layout.make} (param ${fields.map((f) => f.native).join(" ")}) (result eqref)
      (struct.new ${name} (i32.const ${Kind.Record}) (i32.const ${r.id(type)})
        (i32.const ${Number(shared)}) (i32.const ${index})
        ${fields.map((_, i) => `(local.get ${i})`).join(" ")}))
    ${fields.map((f) => f.read).join("")}
    ${r.layouts.hasLenses ? replacement(layout, updates) : ""}
    (func $record.project.${index} (param $v eqref) (param $name i32) (result eqref)
      ${vector(vectors.keys, keys)}
      ${vector(vectors.values, values)}
      ${vector(vectors.references, refs)}
      ${fields
        .map(
          (f) => `
        (if (i32.eq (local.get $name) ${f.token}) (then (return ${f.boxed})))`,
        )
        .join("")}
      unreachable)
  `;
}

// A field lens rebuilds the actual immutable layout, including members
// hidden by a narrower view. Read every unchanged field without boxing.
function replacement(layout: RecordLayout, values: string[]) {
  return `
    (func $record.update.${layout.index} (param $v eqref) (param $key i32) (param $item eqref) (result eqref)
      (local $matched i32) (local $result eqref)
      (local.set $result (call $${layout.make} ${values.join("")}))
      (if (i32.eqz (local.get $matched)) (then unreachable))
      (local.get $result))`;
}

function vector(selector: number, values: string[]) {
  return `
    (if (i32.eq (local.get $name) (i32.const ${selector}))
      (then (return (array.new_fixed $Vec ${values.length} ${values.join(" ")}))))`;
}
