import { objectFields } from "./base.js";
import { Kind, type Names } from "./contract.js";
import { updateRecord } from "./records-typed.js";

/** A place has one mutable root cell. A projection stores its parent place
 * and a field token (zero for a trait payload), never a stale parent value.
 * All readers and writers, including resumed calls, follow the same path. */
export function places(r: Names): string {
  return `
    ;; Positive keys are field lenses, zero is a trait payload. A root can
    ;; hold a generic value (-1) or an unboxed integer (-2). Generic writes
    ;; switch it back to a reference, including through a widened view.
    ;; The mutable $data slot holds the root value or a projection's parent.
    (type $Location (sub final $Obj (struct ${objectFields} (field $data (mut eqref)) (field $key (mut i32)) (field $int (mut i32)))))

    (func $location (param $parent eqref) (param $key i32) (result eqref)
      (struct.new $Location (i32.const ${Kind.Place}) (i32.const ${r.id("$place")})
        (i32.const 0) (local.get $parent) (local.get $key) (i32.const 0)))

    (func $cell.i32 (param $v i32) (result eqref)
      (struct.new $Location (i32.const ${Kind.Place}) (i32.const ${r.id("$place")})
        (i32.const 0) (ref.null eq) (i32.const -2) (local.get $v)))

    (func $read.i32 (param $p eqref) (result i32)
      (local $loc (ref $Location))
      (local.set $loc (ref.cast (ref $Location) (local.get $p)))
      (if (i32.eq (struct.get $Location $key (local.get $loc)) (i32.const -2))
        (then (return (struct.get $Location $int (local.get $loc)))))
      (call $unbox.i32 (call $read (local.get $p))))

    (func $write.i32 (param $p eqref) (param $v i32)
      (local $loc (ref $Location))
      (local.set $loc (ref.cast (ref $Location) (local.get $p)))
      (if (i32.eq (struct.get $Location $key (local.get $loc)) (i32.const -2))
        (then (struct.set $Location $int (local.get $loc) (local.get $v)))
        (else (call $write (local.get $p) (call $box.i32 (local.get $v))))))

    (func $cell (param $v eqref) (result eqref)
      (call $location (local.get $v) (i32.const -1)))

    (func $fieldLens (param $p eqref) (param $name i32) (result eqref)
      (call $location (local.get $p) (local.get $name)))

    (func $payload (param $p eqref) (result eqref)
      (call $location (local.get $p) (i32.const 0)))

    ;; Keep the common root read small enough to inline. Only projections
    ;; need to follow the current parent value through another read.
    (func $read (param $p eqref) (result eqref)
      (local $loc (ref $Location))
      (local.set $loc (ref.cast (ref $Location) (local.get $p)))
      (if (result eqref) (i32.eq (struct.get $Location $key (local.get $loc)) (i32.const -1))
        (then (struct.get $Location $data (local.get $loc)))
        (else (call $read.indirect (local.get $loc)))))

    (func $read.indirect (param $loc (ref $Location)) (result eqref)
      (local $parent eqref) (local $key i32)
      (local.set $key (struct.get $Location $key (local.get $loc)))
      (if (i32.eq (local.get $key) (i32.const -2))
        (then (return (call $box.i32 (struct.get $Location $int (local.get $loc))))))
      (local.set $parent (struct.get $Location $data (local.get $loc)))
      (if (i32.eqz (local.get $key))
        (then (return (call $trait.value (call $read (local.get $parent))))))
      (call $field (call $read (local.get $parent)) (local.get $key)))

    (func $write (param $p eqref) (param $v eqref)
      (local $loc (ref null $Location)) (local $key i32) (local $parent eqref)
      (local $old eqref) (local $update i32)
      (local.set $loc (ref.cast (ref $Location) (local.get $p)))
      (local.set $key (struct.get $Location $key (local.get $loc)))
      (if (i32.lt_s (local.get $key) (i32.const 0))
        (then
          (struct.set $Location $key (local.get $loc) (i32.const -1))
          (struct.set $Location $data (local.get $loc) (local.get $v))
          (return)))

      (local.set $parent (struct.get $Location $data (local.get $loc)))
      (local.set $old (call $read (local.get $parent)))
      (if (i32.eqz (local.get $key))
        (then (return_call $write (local.get $parent) (call $trait.replace (local.get $old) (local.get $v)))))

      (block $concrete (loop $witness
        (br_if $concrete (i32.ne (call $kind (local.get $old)) (i32.const ${Kind.Trait})))
        (local.set $parent (call $payload (local.get $parent)))
        (local.set $update (call $projection (call $trait.site (local.get $old)) (local.get $key) (i32.const 1)))
        (if (local.get $update)
          (then
            (drop (call $sync (local.get $update) (array.new_fixed $Vec 2 (local.get $parent) (local.get $v))))
            (return)))
        (local.set $old (call $trait.value (local.get $old)))
        (br $witness)))
      (return_call $write (local.get $parent)
        (call $record.updated (local.get $old) (local.get $key) (local.get $v))))

    (func $record.updated (param $old eqref) (param $key i32) (param $v eqref) (result eqref)
      (local $src eqref) (local $dst eqref)
      ${updateRecord(r)}
      (local.set $src (call $values (local.get $old)))
      (local.set $dst (call $vec (call $len (local.get $src))))
      (array.copy $Vec $Vec
        (ref.cast (ref $Vec) (local.get $dst)) (i32.const 0)
        (ref.cast (ref $Vec) (local.get $src)) (i32.const 0) (call $len (local.get $src)))
      (call $put (local.get $dst) (call $record.index (local.get $old) (local.get $key)) (local.get $v))
      (if (i32.eq (call $kind (local.get $old)) (i32.const ${Kind.Tuple}))
        (then (return (call $tuple (call $type (local.get $old)) (local.get $dst)))))
      (call $record (call $type (local.get $old)) (call $keys (local.get $old)) (local.get $dst)))

    (func $op.cell (param $s i32) (param $a eqref) (result eqref)
      (call $cell (call $at (local.get $a) (i32.const 0))))

    (func $op.lens (param $s i32) (param $a eqref) (result eqref)
      (call $fieldLens (call $at (local.get $a) (i32.const 0)) (call $siteName (local.get $s))))

    (func $op.read (param $s i32) (param $a eqref) (result eqref)
      (call $read (call $at (local.get $a) (i32.const 0))))

    (func $op.write (param $s i32) (param $a eqref) (result eqref)
      (call $write (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1)))
      (ref.null eq))
  `;
}
