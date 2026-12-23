import { Kind, type Names } from "./contract.js";

/** Closure representation, argument packing and witness lookup do not
 * depend on how a backend transfers control to a selected target. */
export function calls(r: Names) {
  return `
    (type $Closure (struct (field $target i32) (field $captures eqref)))
    (func $closure (param $target i32) (param $captures eqref) (result eqref)
      (call $obj (i32.const ${Kind.Closure}) (i32.const ${r.id("fn")})
        (struct.new $Closure (local.get $target) (local.get $captures))))
    (func $target (param $v eqref) (result i32)
      (struct.get $Closure $target (ref.cast (ref $Closure) (call $data (local.get $v)))))
    (func $captures (param $v eqref) (result eqref)
      (struct.get $Closure $captures (ref.cast (ref $Closure) (call $data (local.get $v)))))
    (func $op.closure (param $s i32) (param $a eqref) (result eqref)
      (call $closure (call $siteName (local.get $s)) (local.get $a)))

    (func $join (param $a eqref) (param $b eqref) (param $skip i32) (result eqref)
      (local $n i32) (local $m i32) (local $result (ref null $Vec))
      (local.set $n (call $len (local.get $a)))
      (local.set $m (i32.sub (call $len (local.get $b)) (local.get $skip)))
      (if (i32.eqz (i32.or (local.get $n) (local.get $skip))) (then (return (local.get $b))))
      (local.set $result (array.new_default $Vec (i32.add (local.get $n) (local.get $m))))
      (array.copy $Vec $Vec (local.get $result) (i32.const 0)
        (ref.cast (ref $Vec) (local.get $a)) (i32.const 0) (local.get $n))
      (array.copy $Vec $Vec (local.get $result) (local.get $n)
        (ref.cast (ref $Vec) (local.get $b)) (local.get $skip) (local.get $m))
      (local.get $result))
    (func $op.invoke (param $s i32) (param $a eqref) (result eqref)
      (local $fn eqref)
      (local.set $fn (call $at (local.get $a) (i32.const 0)))
      (return_call $sync (call $target (local.get $fn))
        (call $join (call $captures (local.get $fn)) (local.get $a) (i32.const 1))))

    ;; For an existential receiver the selected implementation can belong
    ;; to an enclosing trait itself. Project through exactly those wrappers
    ;; we crossed, and preserve their witnesses on a mutable write-back.
    (func $resolve (param $s i32) (param $a eqref) (result i32)
      (local $mutable i32) (local $place eqref) (local $value eqref)
      (local $payload eqref) (local $target i32)
      (local.set $mutable (i32.eq (call $siteName (local.get $s)) (i32.const ${r.id("mutable")})))
      (local.set $place (call $at (local.get $a) (i32.const 0)))
      (local.set $value (if (result eqref) (local.get $mutable)
        (then (call $read (local.get $place))) (else (local.get $place))))
      (loop $witness
        (if (i32.ne (call $kind (local.get $value)) (i32.const ${Kind.Trait}))
          (then (call $fail (local.get $s) (i32.const ${r.id("Missing trait implementation")}))))
        (local.set $payload (call $data (local.get $value)))
        (local.set $target (call $siteTarget (local.get $s)
          (call $unbox.i32 (call $at (local.get $payload) (i32.const 0)))))
        (local.set $value (call $at (local.get $payload) (i32.const 1)))
        (if (local.get $mutable) (then (local.set $place (call $payload (local.get $place)))))
        (br_if $witness (i32.eqz (local.get $target))))
      (call $put (local.get $a) (i32.const 0)
        (if (result eqref) (local.get $mutable) (then (local.get $place)) (else (local.get $value))))
      (local.get $target))
    (func $op.dispatch (param $s i32) (param $a eqref) (result eqref)
      (return_call $sync (call $resolve (local.get $s) (local.get $a)) (local.get $a)))
  `;
}
