/** A miss returns the complemented insertion index. Preserve it across a
 * factory invocation together with its nonzero hash. The private std
 * wrapper holds the exclusive loan throughout, even if the factory waits. */
export const edits = `
  (func $op.dict_vacant (param $s i32) (param $a eqref) (result eqref)
    (local $t (ref $Table)) (local $key eqref) (local $hash i32) (local $i i32)
    (local.set $t (call $table (call $at (local.get $a) (i32.const 0))))
    (local.set $key (call $at (local.get $a) (i32.const 1)))
    (local.set $hash (call $table.hash (local.get $t) (local.get $key)))
    (local.set $i (call $table.probe (local.get $t) (local.get $hash) (local.get $key) (i32.const 0)))
    (if (i32.ge_s (local.get $i) (i32.const 0)) (then (return (call $box.i64 (i64.const 0)))))
    (call $box.i64 (i64.or (i64.shl (i64.extend_i32_u (local.get $hash)) (i64.const 32))
      (i64.extend_i32_u (local.get $i)))))

  (func $op.dict_fill_vacant (param $s i32) (param $a eqref) (result eqref)
    (local $place eqref) (local $pending i64)
    (local.set $place (call $at (local.get $a) (i32.const 0)))
    (local.set $pending (call $unbox.i64 (call $at (local.get $a) (i32.const 1))))
    (call $table.add (local.get $place) (call $read (local.get $place))
      (i32.wrap_i64 (i64.shr_u (local.get $pending) (i64.const 32))) (i32.wrap_i64 (local.get $pending))
      (call $at (local.get $a) (i32.const 2)) (call $copy (call $at (local.get $a) (i32.const 3))))
    (ref.null eq))

  (func $op.dict_update (param $s i32) (param $a eqref) (result eqref)
    (call $box.bool (call $table.edit (call $at (local.get $a) (i32.const 0))
      (call $at (local.get $a) (i32.const 1)) (ref.null eq) (call $at (local.get $a) (i32.const 2)))))

  (func $op.dict_update_or_insert (param $s i32) (param $a eqref) (result eqref)
    (drop (call $table.edit (call $at (local.get $a) (i32.const 0))
      (call $at (local.get $a) (i32.const 1)) (call $at (local.get $a) (i32.const 2))
      (call $at (local.get $a) (i32.const 3))))
    (ref.null eq))

  (func $table.edit (param $place eqref) (param $key eqref) (param $make eqref) (param $edit eqref) (result i32)
    (local $source eqref) (local $t (ref $Table)) (local $hash i32) (local $i i32)
    (local $values eqref) (local $initial eqref)
    (local.set $source (call $read (local.get $place)))
    (local.set $t (call $table (local.get $source)))
    (local.set $hash (call $table.hash (local.get $t) (local.get $key)))
    (local.set $i (call $table.probe (local.get $t) (local.get $hash) (local.get $key) (i32.const 0)))
    (if (i32.lt_s (local.get $i) (i32.const 0))
      (then
        (if (ref.is_null (local.get $make)) (then (return (i32.const 0))))
        ;; A factory can return a captured value. Take an independent seed
        ;; before editing it and publish the new entry only on normal return.
        (local.set $initial (call $copy (call $guardedEdit (local.get $make) (call $vec (i32.const 0)))))
        (call $table.add (local.get $place) (local.get $source) (local.get $hash) (local.get $i)
          (local.get $key) (call $collection.edit (local.get $edit) (local.get $initial))))
      (else
        (local.set $t (call $table.writable (local.get $place) (local.get $source) (i32.const 0)))
        (local.set $values (struct.get $Table $values (local.get $t)))
        (call $table.store (local.get $values) (local.get $i)
          (call $collection.edit (local.get $edit) (call $table.load (local.get $values) (local.get $i))))))
    (i32.const 1))
`;
