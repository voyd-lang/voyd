import { Kind, type Names } from "./contract.js";
import type { Artifact } from "../../semantics/codegen-view/index.js";
import { iteration } from "./collections-iteration.js";
import { elements } from "./collections-elements.js";
import { storage } from "./collections-storage.js";
import { edits } from "./collections-edit.js";

export function collections(r: Names, types?: Artifact["types"]): string {
  return [
    storage,
    elements(r, types),
    sequences(r),
    edits(r),
    slices(r),
    iteration(r),
  ].join("\n");
}

function sequences(r: Names): string {
  return `
    (func $op.array (param $s i32) (param $a eqref) (result eqref)
      (call $array (call $siteType (local.get $s)) (local.get $a)))

    (func $op.array_new (param $s i32) (param $a eqref) (result eqref)
      (call $op.array (local.get $s) (local.get $a)))

    (func $op.array_capacity_new (param $s i32) (param $a eqref) (result eqref)
      (local $n i32) (local $type i32)
      (local.set $n (call $unbox.i32 (call $at (local.get $a) (i32.const 0))))
      (if (i32.lt_s (local.get $n) (i32.const 0))
        (then (call $fail (local.get $s) (i32.const ${r.id("Array capacity cannot be negative")}))))
      (local.set $type (call $siteType (local.get $s)))
      (call $ring.new (i32.const ${Kind.Array}) (local.get $type)
        (call $slots.forType (local.get $type) (local.get $n)) (i32.const 0)))

    (func $op.deque_new (param $s i32) (param $a eqref) (result eqref)
      (call $ring.new (i32.const ${Kind.Deque}) (call $siteType (local.get $s))
        (call $vec (i32.const 8)) (i32.const 0)))

    (func $op.array_len (param $s i32) (param $a eqref) (result eqref)
      (call $box.i32 (call $size (call $at (local.get $a) (i32.const 0)))))

    (func $op.deque_len (param $s i32) (param $a eqref) (result eqref)
      (call $op.array_len (local.get $s) (local.get $a)))

    (func $op.array_get (param $s i32) (param $a eqref) (result eqref)
      (call $array.get (local.get $s) (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1)))))

    (func $array.inBounds (param $value eqref) (param $index i32) (result i32)
      (i32.lt_u (local.get $index) (call $size (local.get $value))))

    ;; Raw read after a logical bounds check. The caller snapshots the
    ;; result. Unlike a deque, an Array or FixedArray starts at slot zero.
    (func $array.item (param $value eqref) (param $index i32) (result eqref)
      (call $slots.load (struct.get $Ring $items (call $ring.ref (local.get $value)))
        (local.get $index)))

    (func $array.get (param $s i32) (param $value eqref) (param $index i32) (result eqref)
      (if (result eqref) (call $array.inBounds (local.get $value) (local.get $index))
        (then (call $some (local.get $s) (call $copy (call $array.item (local.get $value) (local.get $index)))))
        (else (call $none))))

    (func $op.fixed_get (param $s i32) (param $a eqref) (result eqref)
      (call $op.array_get (local.get $s) (local.get $a)))

    (func $op.array_set (param $s i32) (param $a eqref) (result eqref)
      (call $array.set (local.get $s) (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1)))
        (call $at (local.get $a) (i32.const 2)))
      (ref.null eq))

    (func $array.checked (param $s i32) (param $place eqref) (param $index i32) (result eqref)
      (call $array.checkIndex (local.get $s) (call $read (local.get $place)) (local.get $index)))

    (func $array.checkIndex (param $s i32) (param $source eqref) (param $index i32) (result eqref)
      (if (i32.eqz (call $array.inBounds (local.get $source) (local.get $index)))
        (then (call $fail (local.get $s) (i32.const ${r.id("Array index out of bounds")}))))
      (local.get $source))

    (func $array.set (param $s i32) (param $place eqref) (param $index i32) (param $value eqref)
      (local $source eqref)
      (local.set $source (call $array.checked (local.get $s) (local.get $place) (local.get $index)))
      (local.set $value (call $copy (local.get $value)))
      (call $slots.store
        (struct.get $Ring $items (call $ring.writable (local.get $place) (local.get $source) (i32.const 0)))
        (local.get $index) (local.get $value)))

    (func $op.array_push (param $s i32) (param $a eqref) (result eqref)
      (call $push (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1)))
      (ref.null eq))

    (func $op.deque_push_back (param $s i32) (param $a eqref) (result eqref)
      (call $op.array_push (local.get $s) (local.get $a)))

    (func $op.deque_push_front (param $s i32) (param $a eqref) (result eqref)
      (call $ring.push
        (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1)) (i32.const 1))
      (ref.null eq))

    (func $op.array_pop (param $s i32) (param $a eqref) (result eqref)
      (call $ring.pop (local.get $s) (call $at (local.get $a) (i32.const 0)) (i32.const 0)))

    (func $op.deque_pop_back (param $s i32) (param $a eqref) (result eqref)
      (call $op.array_pop (local.get $s) (local.get $a)))

    (func $op.deque_pop_front (param $s i32) (param $a eqref) (result eqref)
      (call $ring.pop (local.get $s) (call $at (local.get $a) (i32.const 0)) (i32.const 1)))

    (func $op.deque_front (param $s i32) (param $a eqref) (result eqref)
      (call $ring.peek (local.get $s) (call $at (local.get $a) (i32.const 0)) (i32.const 0)))

    (func $op.deque_back (param $s i32) (param $a eqref) (result eqref)
      (local $value eqref)
      (local.set $value (call $at (local.get $a) (i32.const 0)))
      (call $ring.peek (local.get $s) (local.get $value) (i32.sub (call $size (local.get $value)) (i32.const 1))))

    (func $ring.peek (param $s i32) (param $value eqref) (param $i i32) (result eqref)
      (if (i32.eqz (call $size (local.get $value))) (then (return (call $none))))
      (call $some (local.get $s) (call $copy (call $item (local.get $value) (local.get $i)))))
  `;
}

function slices(r: Names): string {
  return `
    ;; Only Array and FixedArray expose ranges. Their storage always starts at zero.
    (func $array.part (param $source eqref) (param $start i32) (param $count i32) (result (ref array))
      (local $items (ref array)) (local $out (ref array))
      (local.set $items (struct.get $Ring $items (call $ring.ref (local.get $source))))
      (local.set $out (call $slots.allocate (local.get $items) (local.get $count)))
      (call $slots.copy (local.get $out) (i32.const 0) (local.get $items)
        (local.get $start) (local.get $count))
      (call $slots.share (local.get $out) (i32.const 0) (local.get $count))
      (local.get $out))

    (func $op.array_slice (param $s i32) (param $a eqref) (result eqref)
      (local $source eqref) (local $range eqref) (local $bound eqref)
      (local $start i32) (local $end i32)
      (local.set $source (call $at (local.get $a) (i32.const 0)))
      (local.set $range (call $at (local.get $a) (i32.const 1)))
      (local.set $bound (call $field (local.get $range) (i32.const ${r.id("start")})))
      (if (i32.eqz (ref.is_null (local.get $bound)))
        (then (local.set $start (call $unbox.i32 (local.get $bound)))))
      (local.set $bound (call $field (local.get $range) (i32.const ${r.id("end")})))
      (local.set $end
        (if (result i32) (ref.is_null (local.get $bound))
          (then (call $size (local.get $source)))
          (else (i32.add (call $unbox.i32 (local.get $bound))
            (call $unbox.bool (call $field (local.get $range) (i32.const ${r.id("inclusive")})))))))
      (if (i32.or (i32.gt_u (local.get $start) (local.get $end))
                  (i32.gt_u (local.get $end) (call $size (local.get $source))))
        (then (call $fail (local.get $s) (i32.const ${r.id("Array slice out of bounds")}))))
      (call $array.wrap (call $siteType (local.get $s))
        (call $array.part (local.get $source) (local.get $start)
          (i32.sub (local.get $end) (local.get $start)))))

    (func $op.fixed_new (param $s i32) (param $a eqref) (result eqref)
      (local $source eqref)
      (local.set $source (call $at (local.get $a) (i32.const 0)))
      (call $array.wrap (call $siteType (local.get $s))
        (call $array.part (local.get $source) (i32.const 0) (call $size (local.get $source)))))

    ;; Unsigned comparisons reject negative offsets and lengths. Subtract from
    ;; the known bound to avoid wrapping when checking start + count.
    (func $array.fits (param $value eqref) (param $start i32) (param $count i32) (result i32)
      (local $length i32)
      (local.set $length (call $size (local.get $value)))
      (i32.and (i32.le_u (local.get $start) (local.get $length))
        (i32.le_u (local.get $count) (i32.sub (local.get $length) (local.get $start)))))

    (func $op.fixed_copy (param $s i32) (param $a eqref) (result eqref)
      (local $dst eqref) (local $source eqref)
      (local $start i32) (local $to i32) (local $count i32) (local $out (ref array))
      (local.set $dst (call $at (local.get $a) (i32.const 0)))
      (local.set $source (call $at (local.get $a) (i32.const 1)))
      (local.set $start (call $unbox.i32 (call $at (local.get $a) (i32.const 2))))
      (local.set $to (call $unbox.i32 (call $at (local.get $a) (i32.const 3))))
      (local.set $count (call $unbox.i32 (call $at (local.get $a) (i32.const 4))))
      (if (i32.eqz (i32.and
            (call $array.fits (local.get $source) (local.get $start) (local.get $count))
            (call $array.fits (local.get $dst) (local.get $to) (local.get $count))))
        (then (call $fail (local.get $s) (i32.const ${r.id("FixedArray copy range out of bounds")}))))
      (local.set $out (call $array.part (local.get $dst) (i32.const 0) (call $size (local.get $dst))))
      (call $slots.copy (local.get $out) (local.get $to)
        (struct.get $Ring $items (call $ring.ref (local.get $source))) (local.get $start) (local.get $count))
      (call $slots.share (local.get $out) (local.get $to) (local.get $count))
      (call $array.wrap (call $siteType (local.get $s)) (local.get $out)))
  `;
}
