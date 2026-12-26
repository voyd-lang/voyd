import { Kind, type Names } from "./contract.js";

/** Mutable state belongs to the instance. The continuation backend scopes
 * a synchronous call and reports its completion or unwind. Only this module
 * knows the layouts of the lock, value slot and initializer cache. */
export function guardedValues(r: Names, count?: number) {
  const conflict = r.id("Conflicting access during Ref.update");
  return `
    ;; The caller exclusively owns the enclosing slot. Move its value into
    ;; a local cell, never an address in resizable storage. Normal assignment
    ;; and capture still snapshot any value that enters or leaves the cell.
    (func $collection.edit (param $fn eqref) (param $value eqref) (result eqref)
      (local $place eqref)
      (local.set $place (call $cell (local.get $value)))
      (drop (call $guardedEdit (local.get $fn) (array.new_fixed $Vec 1 (local.get $place))))
      (call $read (local.get $place)))

    (type $Ref (struct (field $id i32) (field $place eqref) (field $locked (mut i32))))
    (global $identity.next (mut i32) (i32.const 0))
    (func $ref (param $v eqref) (result (ref $Ref))
      (ref.cast (ref $Ref) (call $data (local.get $v))))
    (func $identity (param $v eqref) (result i32)
      (struct.get $Ref $id (call $ref (local.get $v))))
    (func $op.ref_new (param $s i32) (param $a eqref) (result eqref)
      (global.set $identity.next (i32.add (global.get $identity.next) (i32.const 1)))
      (call $obj (i32.const ${Kind.Ref}) (call $siteType (local.get $s))
        (struct.new $Ref (global.get $identity.next)
          (call $cell (call $copy (call $at (local.get $a) (i32.const 0)))) (i32.const 0))))
    (func $op.ref_get (param $s i32) (param $a eqref) (result eqref)
      (local $r (ref null $Ref))
      (local.set $r (call $ref (call $at (local.get $a) (i32.const 0))))
      (if (struct.get $Ref $locked (local.get $r))
        (then (call $fail (local.get $s) (i32.const ${conflict}))))
      (call $copy (call $read (struct.get $Ref $place (local.get $r)))))

    (func $tryUpdate (param $s i32) (result i32)
      (i32.eq (call $siteOperation (local.get $s)) (i32.const ${r.id("ref_try_update")})))
    (func $op.ref_try_update (param $s i32) (param $a eqref) (result eqref)
      (return_call $op.ref_update (local.get $s) (local.get $a)))
    (func $op.ref_update (param $s i32) (param $a eqref) (result eqref)
      (local $r (ref null $Ref))
      (local.set $r (call $ref (call $at (local.get $a) (i32.const 0))))
      (if (struct.get $Ref $locked (local.get $r))
        (then
          (if (call $tryUpdate (local.get $s))
            (then (return
              (call $err (local.get $s) (call $unit (i32.const ${r.id("RefConflict")}))))))
          (call $fail (local.get $s) (i32.const ${conflict}))))
      (struct.set $Ref $locked (local.get $r) (i32.const 1))
      (return_call $guardedUpdate (local.get $s) (local.get $r)
        (call $at (local.get $a) (i32.const 1)) (struct.get $Ref $place (local.get $r))))
    (func $unlock (param $r eqref)
      (struct.set $Ref $locked (ref.cast (ref $Ref) (local.get $r)) (i32.const 0)))
    (func $finishUpdate (param $s i32) (param $r eqref) (param $v eqref) (result eqref)
      (call $unlock (local.get $r))
      (if (call $tryUpdate (local.get $s))
        (then (return (call $ok (local.get $s) (local.get $v)))))
      (local.get $v))

    ;; A closed initializer cannot perform an asynchronous platform call.
    ;; A pending marker rejects cycles before any partial value escapes.
    (global $constants (mut eqref) (ref.null eq))
    (func $op.constant (param $s i32) (param $a eqref) (result eqref)
      (local $id i32) (local $state eqref)
      (if (ref.is_null (global.get $constants))
        (then (global.set $constants (call $vec ${count === undefined ? "(table.size $targets)" : `(i32.const ${count + 1})`}))))
      (local.set $id (call $siteName (local.get $s)))
      (local.set $state (call $at (global.get $constants) (local.get $id)))
      (if (ref.is_null (local.get $state))
        (then
          (call $put (global.get $constants) (local.get $id) (call $vec (i32.const 0)))
          (return_call $guardedInitializer (local.get $id) (local.get $a))))
      (if (i32.eqz (call $len (local.get $state)))
        (then (call $fail (local.get $s) (i32.const ${r.id("Recursive constant initializer")}))))
      (call $at (local.get $state) (i32.const 0)))
    (func $publishConstant (param $id i32) (param $v eqref)
      (call $put (global.get $constants) (local.get $id) (array.new_fixed $Vec 1 (local.get $v))))
    (func $discardConstant (param $id i32)
      (call $put (global.get $constants) (local.get $id) (ref.null eq)))
  `;
}
