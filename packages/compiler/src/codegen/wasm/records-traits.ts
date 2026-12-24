import { Kind, type Names } from "./contract.js";
import { projectRecord } from "./records-typed.js";

/** A trait stores its concrete witness independently from its payload's
 * runtime tag. The same variant can be dispatched through a union witness or
 * its own implementation. Field adapters belong to the construction site. */
export function traits(r: Names): string {
  return `
    (func $op.trait (param $s i32) (param $a eqref) (result eqref)
      (local $witness i32)
      (local.set $witness (call $siteArg (local.get $s) (i32.const 0)))
      (if (i32.eqz (local.get $witness))
        (then (local.set $witness (call $siteInput (local.get $s) (i32.const 0)))))
      (call $obj (i32.const ${Kind.Trait}) (i32.const ${r.id("$trait")})
        (array.new_fixed $Vec 3
          (call $box.i32 (local.get $witness))
          (call $copy (call $at (local.get $a) (i32.const 0)))
          (call $box.i32 (local.get $s)))))

    (func $trait.value (param $v eqref) (result eqref)
      (call $at (call $data (local.get $v)) (i32.const 1)))

    ;; A direct call can still require forwarding across outer witnesses.
    ;; A zero key means the compiler proved the outermost layer matches.
    (func $trait.receiver (param $s i32) (param $v eqref) (param $key i32) (result eqref)
      (if (i32.eqz (local.get $key))
        (then (return_call $trait.value (local.get $v))))
      (loop $witness
        (if (i32.ne (call $kind (local.get $v)) (i32.const ${Kind.Trait}))
          (then (call $fail (local.get $s) (i32.const ${r.id("Missing trait implementation")}))))
        (if (i32.eq (local.get $key)
              (call $unbox.i32 (call $at (call $data (local.get $v)) (i32.const 0))))
          (then (return_call $trait.value (local.get $v))))
        (local.set $v (call $trait.value (local.get $v)))
        (br $witness)))

    (func $trait.site (param $v eqref) (result i32)
      (call $unbox.i32 (call $at (call $data (local.get $v)) (i32.const 2))))

    (func $trait.replace (param $v eqref) (param $item eqref) (result eqref)
      (call $obj (i32.const ${Kind.Trait}) (call $type (local.get $v))
        (array.new_fixed $Vec 3
          (call $at (call $data (local.get $v)) (i32.const 0))
          (local.get $item)
          (call $at (call $data (local.get $v)) (i32.const 2)))))

    (func $op.trait_payload (param $s i32) (param $a eqref) (result eqref)
      (local $v eqref)
      (local.set $v (call $at (local.get $a) (i32.const 0)))
      (loop $unwrap
        (if (i32.ne (call $kind (local.get $v)) (i32.const ${Kind.Trait}))
          (then (return (local.get $v))))
        (local.set $v (call $trait.value (local.get $v)))
        (br $unwrap)))

    (func $field (param $v eqref) (param $name i32) (result eqref)
      (local $project i32)
      (block $concrete (loop $witness
        (br_if $concrete (i32.ne (call $kind (local.get $v)) (i32.const ${Kind.Trait})))
        (local.set $project (call $projection (call $trait.site (local.get $v)) (local.get $name) (i32.const 0)))
        (local.set $v (call $trait.value (local.get $v)))
        (if (local.get $project)
          (then (return_call $sync (local.get $project) (array.new_fixed $Vec 1 (local.get $v)))))
        (br $witness)))
      ${projectRecord(r, "field")}
      (call $at (call $values (local.get $v)) (call $record.index (local.get $v) (local.get $name))))

    ;; An exact projected assignment replaces the payload and retains every
    ;; witness, including witnesses nested inside tuple positions.
    (func $op.trait_rebind (param $s i32) (param $a eqref) (result eqref)
      (call $trait.rebind (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1))))

    (func $trait.rebind (param $old eqref) (param $v eqref) (result eqref)
      (local $items eqref) (local $i i32)
      (if (i32.eq (call $kind (local.get $old)) (i32.const ${Kind.Trait}))
        (then (return (call $trait.replace (local.get $old)
          (call $trait.rebind (call $trait.value (local.get $old)) (local.get $v))))))
      (if (i32.ne (call $kind (local.get $old)) (i32.const ${Kind.Tuple}))
        (then (return (local.get $v))))
      (local.set $items (call $vec (call $len (call $values (local.get $old)))))
      (block $done (loop $pair
        (br_if $done (i32.ge_u (local.get $i) (call $len (local.get $items))))
        (call $put (local.get $items) (local.get $i)
          (call $trait.rebind
            (call $at (call $values (local.get $old)) (local.get $i))
            (call $at (call $values (local.get $v)) (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pair)))
      (call $tuple (call $type (local.get $old)) (local.get $items)))
  `;
}
