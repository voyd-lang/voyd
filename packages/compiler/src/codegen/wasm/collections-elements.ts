import type { Artifact } from "../../semantics/codegen-view/index.js";
import type { Names } from "./contract.js";

const widths = [
  { type: "i32", name: "Ints" },
  { type: "i64", name: "Longs" },
  { type: "f32", name: "Floats" },
  { type: "f64", name: "Doubles" },
] as const;

type Width = (typeof widths)[number];
type Types = Artifact["types"];

export function packedElement(info: Types[string] | undefined) {
  if (
    info?.kind !== "builtin" ||
    (info.name !== "Array" && info.name !== "FixedArray")
  )
    return;
  return widths.find((width) => width.type === info.args?.[0]);
}

/** Only link representations actually used by this module. The outer ring
 * is unchanged. A detach or slice keeps the same backing array type, so
 * copying an arbitrarily long run needs one array.copy per contiguous span. */
export function elements(r: Names, types: Types = {}): string {
  const layouts = new Map<Width, number[]>();
  for (const [id, info] of Object.entries(types)) {
    const width = packedElement(info);
    if (width) layouts.set(width, [...(layouts.get(width) ?? []), r.id(id)]);
  }
  // A shared runtime includes every numeric width. Its caller supplies
  // an element token only for exact built-in arrays with packed storage.
  if (r.relocatable)
    for (const width of widths) layouts.set(width, [r.id(width.type)]);
  const resolveType = r.relocatable
    ? "(local.set $type (call $meta.element (local.get $type)))"
    : "";
  const each = (emit: (width: Width) => string) =>
    [...layouts.keys()].map(emit).join("\n");
  return `
    ${each(({ type, name }) => (type === "i32" ? "" : `(type $${name} (array (mut ${type})))`))}

    ;; The public constructor and codecs supply a vector of boxed values.
    ;; Convert only exact built-in arrays and leave open or erased values alone.
    (func $slots.adopt (param $type i32) (param $items (ref $Vec)) (result (ref array))
      ${resolveType}
      ${each((width) =>
        layouts
          .get(width)!
          .map(
            (id) => `
        (if (i32.eq (local.get $type) (i32.const ${id}))
          (then (return (call $slots.unpack.${width.type} (local.get $items)))))`,
          )
          .join("\n"),
      )}
      (local.get $items))

    (func $slots.forType (param $type i32) (param $n i32) (result (ref array))
      ${resolveType}
      ${each((width) =>
        layouts
          .get(width)!
          .map(
            (id) => `
        (if (i32.eq (local.get $type) (i32.const ${id}))
          (then (return (array.new_default $${width.name} (local.get $n)))))`,
          )
          .join("\n"),
      )}
      (array.new_default $Vec (local.get $n)))

    (func $slots.allocate (param $items (ref array)) (param $n i32) (result (ref array))
      ${each(
        ({ name }) => `
        (if (ref.test (ref $${name}) (local.get $items))
          (then (return (array.new_default $${name} (local.get $n)))))`,
      )}
      (array.new_default $Vec (local.get $n)))

    (func $slots.copy (param $dst (ref array)) (param $to i32)
        (param $src (ref array)) (param $from i32) (param $n i32)
      ${layouts.size ? copyAcrossLayouts : ""}
      ${each(
        ({ name }) => `
        (if (ref.test (ref $${name}) (local.get $src))
          (then
            (array.copy $${name} $${name}
              (ref.cast (ref $${name}) (local.get $dst)) (local.get $to)
              (ref.cast (ref $${name}) (local.get $src)) (local.get $from) (local.get $n))
            (return)))`,
      )}
      (array.copy $Vec $Vec
        (ref.cast (ref $Vec) (local.get $dst)) (local.get $to)
        (ref.cast (ref $Vec) (local.get $src)) (local.get $from) (local.get $n)))

    ;; Recover the concrete vector once on the common reference path.
    ;; Packed numeric storage still needs width-specific boxing.
    (func $slots.load (param $items (ref array)) (param $i i32) (result eqref)
      (block $packed
        (return (array.get $Vec
          (block $vector (result (ref $Vec))
            (drop (br_on_cast $vector (ref array) (ref $Vec) (local.get $items)))
            (br $packed))
          (local.get $i))))
      (call $slots.load.packed (local.get $items) (local.get $i)))

    (func $slots.load.packed (param $items (ref array)) (param $i i32) (result eqref)
      ${each(
        ({ type, name }) => `
        (if (ref.test (ref $${name}) (local.get $items))
          (then (return (call $box.${type}
            (array.get $${name} (ref.cast (ref $${name}) (local.get $items)) (local.get $i))))))`,
      )}
      unreachable)

    (func $slots.store (param $items (ref array)) (param $i i32) (param $value eqref)
      ${each(
        ({ type, name }) => `
        (if (ref.test (ref $${name}) (local.get $items))
          (then
            (array.set $${name} (ref.cast (ref $${name}) (local.get $items)) (local.get $i)
              (call $unbox.${type} (local.get $value)))
            (return)))`,
      )}
      (call $put (local.get $items) (local.get $i) (local.get $value)))
    ;; A closed immutable reference has no nested storage to mark shared.
    ;; Unlike a deque an array always appends at its current length.
    (func $array.push.ref (param $place eqref) (param $value eqref)
      (local $ring (ref $Ring)) (local $i i32)
      (local.set $ring (call $ring.ref (call $read (local.get $place))))
      ;; Only shared or full arrays need the general detach/grow path.
      (if (i32.or (struct.get $Ring $shared (local.get $ring))
            (i32.eq (struct.get $Ring $length (local.get $ring))
              (array.len (struct.get $Ring $items (local.get $ring)))))
        (then (local.set $ring
          (call $ring.writable (local.get $place) (local.get $ring) (i32.const 1)))))
      (local.set $i (struct.get $Ring $length (local.get $ring)))
      (call $put (struct.get $Ring $items (local.get $ring)) (local.get $i) (local.get $value))
      (struct.set $Ring $length (local.get $ring) (i32.add (local.get $i) (i32.const 1))))
    ${each(nativeAccess)}
  `;
}

// A host-supplied erased vector can participate in a fixed copy alongside
// a typed array. The different representations guarantee distinct storage.
const copyAcrossLayouts = `
      (if (i32.ne (ref.test (ref $Vec) (local.get $src))
                  (ref.test (ref $Vec) (local.get $dst)))
        (then (loop $convert
          (if (i32.eqz (local.get $n)) (then (return)))
          (call $slots.store (local.get $dst) (local.get $to)
            (call $slots.load (local.get $src) (local.get $from)))
          (local.set $from (i32.add (local.get $from) (i32.const 1)))
          (local.set $to (i32.add (local.get $to) (i32.const 1)))
          (local.set $n (i32.sub (local.get $n) (i32.const 1)))
          (br $convert))))`;

/** Mutable operands arrive as an opaque place. A scalar may also be pushed
 * into a reference array, so check the actual storage before the write. */
function nativeAccess({ type, name }: Width): string {
  return `
    (func $array.at.${type} (param $s i32) (param $source eqref) (param $i i32) (result ${type})
      (call $array.item.${type}
        (call $array.checkIndex (local.get $s) (local.get $source) (local.get $i)) (local.get $i)))

    (func $slots.unpack.${type} (param $items (ref $Vec)) (result (ref array))
      (local $out (ref $${name})) (local $i i32)
      (local.set $out (array.new_default $${name} (array.len (local.get $items))))
      (block $done (loop $next
        (br_if $done (i32.ge_u (local.get $i) (array.len (local.get $items))))
        (array.set $${name} (local.get $out) (local.get $i)
          (call $unbox.${type} (array.get $Vec (local.get $items) (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next)))
      (local.get $out))

    (func $array.item.${type} (param $source eqref) (param $i i32) (result ${type})
      (local $items (ref array))
      (local.set $items (struct.get $Ring $items (call $ring.ref (local.get $source))))
      (if (result ${type}) (ref.test (ref $${name}) (local.get $items))
        (then (array.get $${name} (ref.cast (ref $${name}) (local.get $items)) (local.get $i)))
        (else (call $unbox.${type} (call $at (local.get $items) (local.get $i))))))

    ;; The Optional test has already proved the source nonempty. A shared
    ;; array still detaches before the new length becomes observable.
    (func $array.take.${type} (param $place eqref) (param $source eqref) (result ${type})
      (local $ring (ref $Ring)) (local $items (ref array)) (local $i i32) (local $value ${type})
      (local.set $ring (call $ring.writable (local.get $place) (local.get $source) (i32.const 0)))
      (local.set $i (i32.sub (struct.get $Ring $length (local.get $ring)) (i32.const 1)))
      (local.set $items (struct.get $Ring $items (local.get $ring)))
      (struct.set $Ring $length (local.get $ring) (local.get $i))
      (if (ref.test (ref $${name}) (local.get $items))
        (then (return (array.get $${name} (ref.cast (ref $${name}) (local.get $items)) (local.get $i)))))
      (local.set $value (call $unbox.${type} (call $at (local.get $items) (local.get $i))))
      (call $put (local.get $items) (local.get $i) (ref.null eq))
      (local.get $value))

    (func $array.store.${type} (param $ring (ref $Ring)) (param $i i32) (param $value ${type})
      (local $items (ref array))
      (local.set $items (struct.get $Ring $items (local.get $ring)))
      (if (ref.test (ref $${name}) (local.get $items))
        (then (array.set $${name} (ref.cast (ref $${name}) (local.get $items))
          (local.get $i) (local.get $value)))
        (else (call $put (local.get $items) (local.get $i) (call $box.${type} (local.get $value))))))

    (func $array.set.${type} (param $s i32) (param $place eqref) (param $i i32) (param $value ${type})
      (call $array.store.${type}
        (call $ring.writable (local.get $place)
          (call $array.checked (local.get $s) (local.get $place) (local.get $i)) (i32.const 0))
        (local.get $i) (local.get $value)))

    (func $array.push.${type} (param $place eqref) (param $value ${type})
      (local $ring (ref $Ring)) (local $i i32)
      (local.set $ring (call $ring.writable (local.get $place) (call $read (local.get $place)) (i32.const 1)))
      (local.set $i (struct.get $Ring $length (local.get $ring)))
      (call $array.store.${type} (local.get $ring) (local.get $i) (local.get $value))
      (struct.set $Ring $length (local.get $ring) (i32.add (local.get $i) (i32.const 1))))
  `;
}
