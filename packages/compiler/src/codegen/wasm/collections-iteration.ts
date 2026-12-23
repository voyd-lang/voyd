import { Kind, type Names } from "./contract.js";

/** A cursor snapshots the source once. Advances replace the cursor value,
 * so a copied iterator keeps its original position across a suspension. */
export function iteration(r: Names): string {
  return `
    (type $SequenceCursor (struct (field $source eqref) (field $index eqref) (field $done i32)))

    (func $cursor.ref (param $cursor eqref) (result (ref $SequenceCursor))
      (ref.cast (ref $SequenceCursor) (call $data (local.get $cursor))))

    (func $op.iter (param $s i32) (param $a eqref) (result eqref)
      (local $source eqref) (local $index eqref)
      (local.set $source (call $copy (call $at (local.get $a) (i32.const 0))))
      (if (i32.eq (call $kind (local.get $source)) (i32.const ${Kind.Record}))
        (then
          (local.set $index (call $field (local.get $source) (i32.const ${r.id("start")})))
          (if (i32.or (ref.is_null (local.get $index))
                      (ref.is_null (call $field (local.get $source) (i32.const ${r.id("end")}))))
            (then (call $fail (local.get $s) (i32.const ${r.id("Iteration requires both range bounds")})))))
        (else (local.set $index (call $box.i32 (i32.const 0)))))
      (call $obj (i32.const ${Kind.Cursor}) (call $siteType (local.get $s))
        (struct.new $SequenceCursor (local.get $source) (local.get $index) (i32.const 0))))

    (func $advance (param $place eqref) (param $index eqref) (param $done i32)
      (local $cursor eqref) (local $source eqref)
      (local.set $cursor (call $read (local.get $place)))
      (local.set $source (struct.get $SequenceCursor $source (call $cursor.ref (local.get $cursor))))
      (call $write (local.get $place)
        (call $obj (i32.const ${Kind.Cursor}) (call $type (local.get $cursor))
          (struct.new $SequenceCursor (local.get $source) (local.get $index) (local.get $done)))))

    (func $op.next (param $s i32) (param $a eqref) (result eqref)
      (local $place eqref) (local $cursor eqref) (local $state (ref $SequenceCursor))
      (local $source eqref) (local $index eqref) (local $slot i32)
      (local.set $place (call $at (local.get $a) (i32.const 0)))
      (local.set $cursor (call $read (local.get $place)))
      (local.set $state (call $cursor.ref (local.get $cursor)))
      (if (struct.get $SequenceCursor $done (local.get $state)) (then (return (call $none))))
      (local.set $source (struct.get $SequenceCursor $source (local.get $state)))
      (local.set $index (struct.get $SequenceCursor $index (local.get $state)))
      (if (i32.eq (call $kind (local.get $source)) (i32.const ${Kind.Record}))
        (then (return (call $cursor.range (local.get $s) (local.get $place)
          (local.get $source) (local.get $index)))))
      (local.set $slot (call $unbox.i32 (local.get $index)))
      (if (i32.eq (call $kind (local.get $source)) (i32.const ${Kind.Table}))
        (then
          (return (call $tableNext (call $typeArg (call $type (local.get $cursor)) (i32.const 0))
            (local.get $source) (local.get $place) (local.get $slot) (local.get $s)))))
      (if (i32.ge_u (local.get $slot) (call $size (local.get $source))) (then (return (call $none))))
      (call $advance (local.get $place) (call $box.i32 (i32.add (local.get $slot) (i32.const 1))) (i32.const 0))
      (call $some (local.get $s) (call $copy (call $item (local.get $source) (local.get $slot)))))

    (func $cursor.bound (param $value eqref) (param $wide i32) (result i64)
      (if (result i64) (local.get $wide)
        (then (call $unbox.i64 (local.get $value)))
        (else (i64.extend_i32_s (call $unbox.i32 (local.get $value))))))

    ;; Compare first. An inclusive maximum endpoint never needs max + 1.
    (func $cursor.range (param $s i32) (param $place eqref) (param $range eqref) (param $index eqref)
        (result eqref)
      (local $wide i32) (local $n i64) (local $end i64)
      (local.set $wide (i32.eq (call $type (local.get $index)) (i32.const ${r.id("i64")})))
      (local.set $n (call $cursor.bound (local.get $index) (local.get $wide)))
      (local.set $end
        (call $cursor.bound (call $field (local.get $range) (i32.const ${r.id("end")})) (local.get $wide)))
      (if (i64.gt_s (local.get $n) (local.get $end)) (then (return (call $none))))
      (if (i64.eq (local.get $n) (local.get $end))
        (then
          (if (i32.eqz (call $unbox.bool (call $field (local.get $range) (i32.const ${r.id("inclusive")}))))
            (then (return (call $none))))
          (call $advance (local.get $place) (local.get $index) (i32.const 1)))
        (else
          (local.set $n (i64.add (local.get $n) (i64.const 1)))
          (call $advance (local.get $place)
            (if (result eqref) (local.get $wide)
              (then (call $box.i64 (local.get $n)))
              (else (call $box.i32 (i32.wrap_i64 (local.get $n)))))
            (i32.const 0))))
      (call $some (local.get $s) (local.get $index)))
  `;
}
