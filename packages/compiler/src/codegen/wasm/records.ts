import { Kind, type Names } from "./contract.js";
import { places } from "./records-places.js";
import { snapshots } from "./records-snapshots.js";
import { traits } from "./records-traits.js";
import { projectRecord, typedRecords } from "./records-typed.js";

/** The generic representation uses parallel immutable vectors. Typed
 * records project the same vectors on demand, preserving every field
 * behind a narrower structural view. Tuples need only positional values. */
export function records(r: Names): string {
  return `
    (type $Record (struct (field $keys eqref) (field $values eqref)))
    ${typedRecords(r)}

    (func $record (param $type i32) (param $keys eqref) (param $values eqref) (result eqref)
      (call $obj (i32.const ${Kind.Record}) (local.get $type)
        (struct.new $Record (local.get $keys) (local.get $values))))

    ;; Host projections must never dispatch to a trait witness.
    (func $recordField (param $v eqref) (param $name i32) (result eqref)
      (if (i32.ne (call $kind (local.get $v)) (i32.const ${Kind.Record})) (then unreachable))
      (return_call $field (local.get $v) (local.get $name)))

    (func $tuple (param $type i32) (param $items eqref) (result eqref)
      (call $obj (i32.const ${Kind.Tuple}) (local.get $type) (local.get $items)))

    (func $keys (param $v eqref) (result eqref)
      ${projectRecord(r, "keys")}
      (struct.get $Record $keys (ref.cast (ref $Record) (call $data (local.get $v)))))

    (func $values (param $v eqref) (result eqref)
      (if (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Tuple}))
        (then (return (call $data (local.get $v)))))
      ${projectRecord(r, "values")}
      (struct.get $Record $values (ref.cast (ref $Record) (call $data (local.get $v)))))

    (func $record.index (param $v eqref) (param $name i32) (result i32)
      (local $keys eqref) (local $i i32)
      (if (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Tuple}))
        (then (return (call $tupleIndex (local.get $name)))))
      (local.set $keys (call $keys (local.get $v)))
      (loop $search
        (if (i32.eq (call $unbox.i32 (call $at (local.get $keys) (local.get $i))) (local.get $name))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $search (i32.lt_u (local.get $i) (call $len (local.get $keys)))))
      ;; A missing field is an invalid typed projection.
      (unreachable))

    (func $op.field (param $s i32) (param $a eqref) (result eqref)
      (call $field (call $at (local.get $a) (i32.const 0)) (call $siteName (local.get $s))))

    (func $op.tuple (param $s i32) (param $a eqref) (result eqref)
      (call $tuple (call $siteType (local.get $s)) (local.get $a)))

    (func $op.range (param $s i32) (param $a eqref) (result eqref)
      (call $record (call $siteType (local.get $s))
        (array.new_fixed $Vec 3
          (call $box.i32 (i32.const ${r.id("start")}))
          (call $box.i32 (i32.const ${r.id("end")}))
          (call $box.i32 (i32.const ${r.id("inclusive")})))
        (array.new_fixed $Vec 3
          (call $at (local.get $a) (i32.const 0))
          (call $at (local.get $a) (i32.const 1))
          (call $box.bool (i32.eq (call $siteName (local.get $s)) (i32.const ${r.id("inclusive")}))))))

    ${construction}
    ${variants(r)}
    ${traits(r)}
    ${places(r)}
    ${snapshots(r)}
  `;
}

// The common path retains the argument vector. A spread sees only the
// declared input fields and writes in argument order, so later entries win.
const construction = `
  (func $op.record (param $s i32) (param $a eqref) (result eqref)
    (local $n i32) (local $i i32) (local $keys eqref) (local $name i32)
    (local.set $n (call $len (local.get $a)))
    (local.set $keys (call $vec (local.get $n)))
    (block $done (loop $fields
      (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
      (local.set $name (call $siteField (local.get $s) (local.get $i)))
      (if (i32.eqz (local.get $name))
        (then (return_call $record.spread (local.get $s) (local.get $a))))
      (call $put (local.get $keys) (local.get $i) (call $box.i32 (local.get $name)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $fields)))
    (call $record (call $siteType (local.get $s)) (local.get $keys) (local.get $a)))

  (func $record.spread (param $s i32) (param $a eqref) (result eqref)
    (local $type i32) (local $size i32) (local $keys eqref) (local $values eqref)
    (local $record eqref) (local $i i32) (local $item eqref) (local $name i32)
    (local $source i32) (local $j i32)
    (local.set $type (call $siteType (local.get $s)))
    (local.set $size (call $fieldCount (local.get $type)))
    (local.set $keys (call $vec (local.get $size)))
    (local.set $values (call $vec (local.get $size)))
    (local.set $record (call $record (local.get $type) (local.get $keys) (local.get $values)))
    (block $ready (loop $layout
      (br_if $ready (i32.ge_u (local.get $i) (local.get $size)))
      (call $put (local.get $keys) (local.get $i)
        (call $box.i32 (call $fieldName (local.get $type) (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $layout)))
    (local.set $i (i32.const 0))
    (block $done (loop $args
      (br_if $done (i32.ge_u (local.get $i) (call $len (local.get $a))))
      (local.set $item (call $at (local.get $a) (local.get $i)))
      (local.set $name (call $siteField (local.get $s) (local.get $i)))
      (if (local.get $name)
        (then
          (call $put (local.get $values)
            (call $record.index (local.get $record) (local.get $name)) (local.get $item)))
        (else
          (local.set $source (call $siteInput (local.get $s) (local.get $i)))
          (local.set $j (i32.const 0))
          (block $next (loop $copy
            (br_if $next (i32.ge_u (local.get $j) (call $fieldCount (local.get $source))))
            (local.set $name (call $fieldName (local.get $source) (local.get $j)))
            (call $put (local.get $values)
              (call $record.index (local.get $record) (local.get $name))
              (call $field (local.get $item) (local.get $name)))
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $copy)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $args)))
    (local.get $record))
`;

function variants(r: Names): string {
  return `
    (func $unit (param $type i32) (result eqref)
      (call $record (local.get $type) (call $vec (i32.const 0)) (call $vec (i32.const 0))))

    (func $record1 (param $type i32) (param $name i32) (param $value eqref) (result eqref)
      (call $record (local.get $type)
        (array.new_fixed $Vec 1 (call $box.i32 (local.get $name)))
        (array.new_fixed $Vec 1 (local.get $value))))

    (func $none (result eqref) (call $unit (i32.const ${r.id("None")})))

    ${["Some", "Ok", "Err"]
      .map(
        (name) => `
          (func $${name.toLowerCase()} (param $s i32) (param $value eqref) (result eqref)
            (call $record1 (call $variant (call $siteType (local.get $s)) (i32.const ${r.id(name)}))
              (i32.const ${r.id(name === "Err" ? "error" : "value")}) (local.get $value)))
        `,
      )
      .join("")}

    (func $op.is (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (call $isType (call $at (local.get $a) (i32.const 0))
        (call $siteName (local.get $s)))))

    (func $isType (param $v eqref) (param $expected i32) (result i32)
      (local $actual i32)
      (local.set $actual (call $canonical (call $type (local.get $v))))
      (local.set $expected (call $canonical (local.get $expected)))
      (if (i32.eq (local.get $actual) (local.get $expected))
        (then (return (i32.const 1))))
      ;; Foreign data may still carry erased library variants.
      (if (i32.or (i32.eq (local.get $actual) (i32.const ${r.id("Some")}))
                  (i32.or (i32.eq (local.get $actual) (i32.const ${r.id("Ok")}))
                          (i32.eq (local.get $actual) (i32.const ${r.id("Err")}))))
        (then (return
          (i32.eq (call $variant (local.get $expected) (local.get $actual)) (local.get $expected)))))
      (i32.const 0))
  `;
}
