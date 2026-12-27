;; Run the same reply loop on both engines. Exactly one suspension per
;; iteration, no clock or scheduler overhead in the measured region.
(module
  (import "voyd" "ENTRY" (func $call (param i32) (result eqref)))
  (import "voyd" "$status" (func $status (param eqref) (result i32)))
  (import "voyd" "$resume" (func $resume (param eqref eqref) (result eqref)))
  (import "voyd" "$box.i32" (func $box (param i32) (result eqref)))
  (import "voyd" "$unbox.i32" (func $int (param eqref) (result i32)))
  (func $drive (param $q eqref) (param $n i32) (result i32)
    (block $done
      (loop $again
        (br_if $done (i32.eqz (local.get $n)))
        (if (i32.ne (call $status (local.get $q)) (i32.const 1)) (then unreachable))
        (local.set $q (call $resume (local.get $q) (call $box (i32.const 1))))
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $again)))
    (if (call $status (local.get $q)) (then unreachable))
    (call $int (local.get $q)))
  (func (export "ENTRY") (param i32) (result i32)
    (call $drive (call $call (local.get 0)) (local.get 0))))
