import { Kind, type Names } from "../wasm/contract.js";
import { Frame } from "./frames.js";

/** Ref updates and module initializers both need a normal completion and
 * a cleanup path. A pending activation owns the guard, so cancellation
 * releases it by precisely the same walk as local abandonment. */
export function guards(r: Names, count: number) {
  const conflict = r.id("Conflicting access during Ref.update");
  return `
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
    (func $control.ref_try_update (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (return_call $control.ref_update (local.get $s) (local.get $a) (local.get $k)))
    (func $control.ref_update (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $r (ref null $Ref))
      (local.set $r (call $ref (call $at (local.get $a) (i32.const 0))))
      (if (struct.get $Ref $locked (local.get $r))
        (then
          (if (call $tryUpdate (local.get $s))
            (then (return_call $go (local.get $k)
              (call $err (local.get $s) (call $unit (i32.const ${r.id("RefConflict")}))))))
          (call $fail (local.get $s) (i32.const ${conflict}))))
      (struct.set $Ref $locked (local.get $r) (i32.const 1))
      (return_call $invoke (call $at (local.get $a) (i32.const 1))
        (array.new_fixed $Vec 1 (struct.get $Ref $place (local.get $r)))
        (struct.new $Frame (local.get $k) (i32.const ${Frame.Update}) (local.get $s)
          (local.get $r) (call $handlers (local.get $k))
          (i32.or (call $scope (local.get $k)) (i32.const 2)))))
    (func $unlock (param $k eqref)
      (struct.set $Ref $locked (ref.cast (ref $Ref) (call $env (local.get $k))) (i32.const 0)))
    (func $commit (param $k eqref) (param $v eqref) (result eqref)
      (call $unlock (local.get $k))
      (if (call $tryUpdate (call $pc (local.get $k)))
        (then (return (call $ok (call $pc (local.get $k)) (local.get $v)))))
      (local.get $v))

    ;; A closed initializer cannot perform an asynchronous platform call.
    ;; A pending marker rejects cycles before any partial value escapes.
    (global $constants (mut eqref) (ref.null eq))
    (func $control.constant (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $id i32) (local $state eqref)
      (if (ref.is_null (global.get $constants))
        (then (global.set $constants (call $vec (i32.const ${count + 1})))))
      (local.set $id (call $siteName (local.get $s)))
      (local.set $state (call $at (global.get $constants) (local.get $id)))
      (if (ref.is_null (local.get $state))
        (then
          (call $put (global.get $constants) (local.get $id) (call $vec (i32.const 0)))
          (return_call $call (local.get $id) (local.get $a)
            (struct.new $Frame (local.get $k) (i32.const ${Frame.Constant}) (local.get $id)
              (ref.null eq) (ref.null eq) (i32.or (call $scope (local.get $k)) (i32.const 4))))))
      (if (i32.eqz (call $len (local.get $state)))
        (then (call $fail (local.get $s) (i32.const ${r.id("Recursive constant initializer")}))))
      (return_call $go (local.get $k) (call $at (local.get $state) (i32.const 0))))
    (func $publish (param $k eqref) (param $v eqref)
      (call $put (global.get $constants) (call $pc (local.get $k)) (array.new_fixed $Vec 1 (local.get $v))))
    (func $discardConstant (param $k eqref)
      (call $put (global.get $constants) (call $pc (local.get $k)) (ref.null eq)))
  `;
}
