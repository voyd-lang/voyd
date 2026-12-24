import { Kind, type Names } from "./contract.js";
import { projectRecord } from "./records-typed.js";

/** A lens can reach a mutable collection through any number of records,
 * tuples or trait wrappers. Mark these paths once per immutable aggregate.
 * Collection reads take a snapshot when extracting an item. Ref identities,
 * captured places and other runtime handles stay opaque. */
export const snapshots = (r: Names) => `
  (type $Snapshot (struct (field $value eqref) (field $next eqref)))

  (func $record.references (param $v eqref) (result eqref)
    ${projectRecord(r, "references")}
    (call $values (local.get $v)))

  (func $record.share (param $v eqref) (param $pending eqref) (result eqref)
    (local $kind i32)
    (local.set $kind (call $kind (local.get $v)))
    (if (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Array}))
                (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Deque}))
                        (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Table}))
                                (i32.eq (local.get $kind) (i32.const ${Kind.Text})))))
      (then (call $mark (local.get $v)) (return (local.get $pending))))
    (if (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Record}))
                (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Tuple}))
                        (i32.eq (local.get $kind) (i32.const ${Kind.Trait}))))
      (then
        (if (call $shared (local.get $v)) (then (return (local.get $pending))))
        (call $mark (local.get $v))
        (if (i32.eq (local.get $kind) (i32.const ${Kind.Trait}))
          (then (return_call $record.share (call $trait.value (local.get $v)) (local.get $pending))))
        (return (struct.new $Snapshot (call $record.references (local.get $v)) (local.get $pending)))))
    (local.get $pending))

  (func $copy (param $v eqref) (result eqref)
    (local $pending eqref) (local $items eqref) (local $i i32)
    (local.set $pending (call $record.share (local.get $v) (ref.null eq)))
    (block $done (loop $walk
      (br_if $done (ref.is_null (local.get $pending)))
      (local.set $items (struct.get $Snapshot $value (ref.cast (ref $Snapshot) (local.get $pending))))
      (local.set $pending (struct.get $Snapshot $next (ref.cast (ref $Snapshot) (local.get $pending))))
      (local.set $i (i32.const 0))
      (loop $fields
        (br_if $walk (i32.ge_u (local.get $i) (call $len (local.get $items))))
        (local.set $pending (call $record.share (call $at (local.get $items) (local.get $i)) (local.get $pending)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $fields))))
    (local.get $v))

  (func $op.copy (param $s i32) (param $a eqref) (result eqref)
    (call $copy (call $at (local.get $a) (i32.const 0))))
`;
