import { objectFields } from "./base.js";
import { Kind } from "./contract.js";

/**
 * Arrays have head zero. Deques move that head around the same storage.
 * A literal can adopt its argument vector even when its size isn't a power
 * of two. Indexed reads take logical positions in either representation.
 *
 * Owned slots can be edited in place. When a detach creates a second
 * owner, mark the nested storage shared before either copy can be edited.
 */
export const storage = `
  (type $Ring (sub final $Obj (struct ${objectFields}
    (field $items (ref array))
    (field $head (mut i32))
    (field $length (mut i32)))))

  (func $ring.new (param $kind i32) (param $type i32) (param $items eqref) (param $length i32)
      (result eqref)
    (struct.new $Ring (local.get $kind) (local.get $type) (i32.const 0)
      (ref.cast (ref array) (local.get $items)) (i32.const 0) (local.get $length)))

  (func $array (param $type i32) (param $items eqref) (result eqref)
    (call $array.wrap (local.get $type)
      (call $slots.adopt (local.get $type) (ref.cast (ref $Vec) (local.get $items)))))

  (func $array.wrap (param $type i32) (param $items eqref) (result eqref)
    (call $ring.new (i32.const ${Kind.Array}) (local.get $type)
      (local.get $items) (array.len (ref.cast (ref array) (local.get $items)))))

  (func $ring.ref (param $value eqref) (result (ref $Ring))
    (ref.cast (ref $Ring) (local.get $value)))

  (func $size (param $value eqref) (result i32)
    (struct.get $Ring $length (call $ring.ref (local.get $value))))

  (func $ring.index (param $ring (ref $Ring)) (param $offset i32) (result i32)
    (local $slot i32) (local $capacity i32)
    (local.set $slot (i32.add (struct.get $Ring $head (local.get $ring)) (local.get $offset)))
    (local.set $capacity (array.len (struct.get $Ring $items (local.get $ring))))
    (if (result i32) (i32.ge_u (local.get $slot) (local.get $capacity))
      (then (i32.sub (local.get $slot) (local.get $capacity)))
      (else (local.get $slot))))

  (func $item (param $value eqref) (param $index i32) (result eqref)
    (local $ring (ref $Ring))
    (local.set $ring (call $ring.ref (local.get $value)))
    (call $slots.load (struct.get $Ring $items (local.get $ring))
      (call $ring.index (local.get $ring) (local.get $index))))

  ;; A bulk copy of reference slots duplicates ownership, just like
  ;; extracting each individual item. Packed numbers have no children.
  (func $slots.share (param $items eqref) (param $i i32) (param $n i32)
    (if (i32.eqz (ref.test (ref $Vec) (local.get $items))) (then (return)))
    (local.set $n (i32.add (local.get $i) (local.get $n)))
    (loop $next
      (if (i32.ge_u (local.get $i) (local.get $n)) (then (return)))
      (drop (call $copy (call $at (local.get $items) (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $next)))

  ;; Copy in logical order. A wrapped full deque consists of two contiguous spans.
  (func $ring.repack (param $old (ref $Ring)) (param $capacity i32) (result (ref array))
    (local $items (ref array)) (local $out (ref array))
    (local $head i32) (local $length i32) (local $first i32)
    (local.set $items (struct.get $Ring $items (local.get $old)))
    (local.set $head (struct.get $Ring $head (local.get $old)))
    (local.set $length (struct.get $Ring $length (local.get $old)))
    (local.set $out (call $slots.allocate (local.get $items) (local.get $capacity)))
    (local.set $first (i32.sub (array.len (local.get $items)) (local.get $head)))
    (if (i32.gt_u (local.get $first) (local.get $length))
      (then (local.set $first (local.get $length))))
    (call $slots.copy (local.get $out) (i32.const 0)
      (local.get $items) (local.get $head) (local.get $first))
    (if (i32.lt_u (local.get $first) (local.get $length))
      (then
        (call $slots.copy (local.get $out) (local.get $first)
          (local.get $items) (i32.const 0) (i32.sub (local.get $length) (local.get $first)))))
    (if (struct.get $Ring $shared (local.get $old))
      (then (call $slots.share (local.get $out) (i32.const 0) (local.get $length))))
    (local.get $out))

  ;; Keep the common unique, in-capacity path free of allocation work.
  (func $ring.writable (param $place eqref) (param $value eqref) (param $append i32) (result (ref $Ring))
    (local $old (ref $Ring)) (local $capacity i32) (local $needed i32)
    (local.set $old (call $ring.ref (local.get $value)))
    (local.set $capacity (array.len (struct.get $Ring $items (local.get $old))))
    (local.set $needed (i32.add (struct.get $Ring $length (local.get $old)) (local.get $append)))
    (if (i32.gt_u (local.get $needed) (local.get $capacity))
      (then
        (local.set $capacity (select (i32.const 8) (i32.shl (local.get $capacity) (i32.const 1))
          (i32.lt_u (local.get $capacity) (i32.const 4))))
        (return_call $ring.replace (local.get $place) (local.get $value) (local.get $old)
          (select (local.get $needed) (local.get $capacity)
            (i32.gt_u (local.get $needed) (local.get $capacity))))))
    (if (struct.get $Ring $shared (local.get $old))
      (then (return_call $ring.replace (local.get $place) (local.get $value)
        (local.get $old) (local.get $capacity))))
    (local.get $old))

  ;; Detach once, including when a shared sequence also needs to grow.
  (func $ring.replace (param $place eqref) (param $value eqref) (param $old (ref $Ring))
      (param $capacity i32) (result (ref $Ring))
    (local.set $value
      (call $ring.new (struct.get $Ring $kind (local.get $old)) (struct.get $Ring $type (local.get $old))
        (call $ring.repack (local.get $old) (local.get $capacity))
        (struct.get $Ring $length (local.get $old))))
    (call $write (local.get $place) (local.get $value))
    (call $ring.ref (local.get $value)))

  (func $ring.push (param $place eqref) (param $value eqref) (param $front i32)
    (local $ring (ref $Ring)) (local $items (ref array)) (local $slot i32) (local $length i32)
    (local.set $value (call $copy (local.get $value)))
    (local.set $ring (call $ring.writable (local.get $place) (call $read (local.get $place)) (i32.const 1)))
    (local.set $items (struct.get $Ring $items (local.get $ring)))
    (local.set $length (struct.get $Ring $length (local.get $ring)))
    (if (local.get $front)
      (then
        (local.set $slot (struct.get $Ring $head (local.get $ring)))
        (if (i32.eqz (local.get $slot)) (then (local.set $slot (array.len (local.get $items)))))
        (local.set $slot (i32.sub (local.get $slot) (i32.const 1)))
        (struct.set $Ring $head (local.get $ring) (local.get $slot)))
      (else
        (local.set $slot (call $ring.index (local.get $ring) (local.get $length)))))
    (call $slots.store (local.get $items) (local.get $slot) (local.get $value))
    (struct.set $Ring $length (local.get $ring) (i32.add (local.get $length) (i32.const 1))))

  (func $push (param $place eqref) (param $value eqref)
    (call $ring.push (local.get $place) (local.get $value) (i32.const 0)))

  (func $ring.pop (param $s i32) (param $place eqref) (param $front i32) (result eqref)
    (local $source eqref)
    (local.set $source (call $read (local.get $place)))
    (if (i32.eqz (call $size (local.get $source))) (then (return (call $none))))
    (call $some (local.get $s) (call $ring.take (local.get $place) (local.get $source) (local.get $front))))

  ;; The caller has checked that this exact source is nonempty.
  (func $ring.take (param $place eqref) (param $source eqref) (param $front i32) (result eqref)
    (local $ring (ref $Ring)) (local $items (ref array)) (local $slot i32)
    (local $length i32) (local $value eqref)
    (local.set $length (i32.sub (call $size (local.get $source)) (i32.const 1)))
    (local.set $ring (call $ring.writable (local.get $place) (local.get $source) (i32.const 0)))
    (local.set $items (struct.get $Ring $items (local.get $ring)))
    (local.set $slot
      (call $ring.index (local.get $ring) (select (i32.const 0) (local.get $length) (local.get $front))))
    (local.set $value (call $slots.load (local.get $items) (local.get $slot)))
    (if (ref.test (ref $Vec) (local.get $items))
      (then (call $put (local.get $items) (local.get $slot) (ref.null eq))))
    (struct.set $Ring $length (local.get $ring) (local.get $length))
    (if (local.get $front)
      (then (struct.set $Ring $head (local.get $ring) (call $ring.index (local.get $ring) (i32.const 1)))))
    (call $copy (local.get $value)))
`;
