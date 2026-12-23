import type { Names } from "../wasm/contract.js";

/** Positive frame codes select compiler-generated resumption functions.
 * Negative codes are dynamic extents with a result or an unwind action. */
export const Frame = {
  Prompt: -1,
  Installed: -2,
  Clause: -3,
  Tail: -4,
  Access: -5,
  Update: -6,
  Constant: -7,
  Sync: -8,
} as const;

/** The return chain and the handler chain are different. Entering a clause
 * hides its prompt but retains every suspended caller. Resuming can change
 * a return destination without changing the body's visible handlers. */
export function frames(r: Names, count: number) {
  return `
    (type $Resume (func (param eqref i32 eqref eqref) (result eqref)))
    (table $resumers ${count + 1} funcref)
    (type $Frame (struct (field $parent (mut eqref)) (field $code i32)
      (field $pc i32) (field $env eqref) (field $handlers eqref) (field $scope i32)))
    ;; Only the current ordinary Wasm call occupies this root. Returning
    ;; a request transfers the entire root to that request, freeing the
    ;; instance to be entered independently by other tasks.
    (global $active (mut eqref) (ref.null eq))
    (func $abortActive
      (call $unwind (global.get $active) (ref.null eq))
      (global.set $active (ref.null eq))
      ${r.instrument ? "(global.set $live (global.get $paused))" : ""})
    (func $parent (param $k eqref) (result eqref)
      (struct.get $Frame $parent (ref.cast (ref $Frame) (local.get $k))))
    (func $connect (param $k eqref) (param $parent eqref)
      (struct.set $Frame $parent (ref.cast (ref $Frame) (local.get $k)) (local.get $parent)))
    (func $code (param $k eqref) (result i32)
      (struct.get $Frame $code (ref.cast (ref $Frame) (local.get $k))))
    (func $pc (param $k eqref) (result i32)
      (struct.get $Frame $pc (ref.cast (ref $Frame) (local.get $k))))
    (func $env (param $k eqref) (result eqref)
      (struct.get $Frame $env (ref.cast (ref $Frame) (local.get $k))))
    (func $outer (param $k eqref) (result eqref)
      (struct.get $Frame $handlers (ref.cast (ref $Frame) (local.get $k))))
    (func $scope (param $k eqref) (result i32)
      (if (ref.is_null (local.get $k)) (then (return (i32.const 0))))
      (struct.get $Frame $scope (ref.cast (ref $Frame) (local.get $k))))
    (func $handlers (param $k eqref) (result eqref)
      (if (ref.is_null (local.get $k)) (then (return (ref.null eq))))
      (if (i32.or (i32.eq (call $code (local.get $k)) (i32.const ${Frame.Prompt}))
                  (i32.eq (call $code (local.get $k)) (i32.const ${Frame.Installed})))
        (then (return (local.get $k))))
      (call $outer (local.get $k)))
    (func $pushFrame (param $k eqref) (param $code i32) (param $pc i32) (param $env eqref) (result eqref)
      (struct.new $Frame (local.get $k) (local.get $code) (local.get $pc) (local.get $env)
        (call $handlers (local.get $k)) (call $scope (local.get $k))))
    ;; A synchronous callback has a real Wasm caller waiting for its value.
    ;; Link it to the active chain for cleanup, with no inherited handlers.
    (func $guard (param $code i32) (param $pc i32) (param $env eqref) (param $scopeBit i32) (result eqref)
      (struct.new $Frame (global.get $active) (local.get $code) (local.get $pc)
        (local.get $env) (ref.null eq) (i32.or (call $scope (global.get $active)) (local.get $scopeBit))))
    (func $sync (param $id i32) (param $args eqref) (result eqref)
      (return_call $call (local.get $id) (local.get $args)
        (call $guard (i32.const ${Frame.Sync}) (i32.const 0) (ref.null eq) (i32.const 1))))
    (func $go (param $k eqref) (param $v eqref) (result eqref)
      (local $code i32) (local $next eqref)
      (loop $pop
        (global.set $active (local.get $k))
        (if (ref.is_null (local.get $k)) (then (return (local.get $v))))
        (local.set $code (call $code (local.get $k)))
        (local.set $next (call $parent (local.get $k)))
        (if (i32.gt_s (local.get $code) (i32.const 0))
          (then
            (global.set $active (local.get $next))
            (return_call_indirect $resumers (type $Resume)
              (local.get $next) (call $pc (local.get $k)) (call $env (local.get $k))
              (local.get $v) (local.get $code))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Sync}))
          (then (global.set $active (local.get $next)) (return (local.get $v))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Clause}))
          (then (local.set $next (call $finishClause (local.get $k)))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Access}))
          (then (call $release (local.get $k))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Update}))
          (then
            (local.set $v (call $commit (local.get $k) (local.get $v)))
            (global.set $active (local.get $next))
            (return (local.get $v))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Constant}))
          (then
            (call $publish (local.get $k) (local.get $v))
            (global.set $active (local.get $next))
            (return (local.get $v))))
        (local.set $k (local.get $next))
        (br $pop))
      unreachable)

    (func $unwind (param $k eqref) (param $stop eqref)
      (local $code i32)
      (loop $drop
        (if (ref.eq (local.get $k) (local.get $stop)) (then (return)))
        (local.set $code (call $code (local.get $k)))
        ${r.instrument ? "(if (i32.gt_s (local.get $code) (i32.const 0)) (then (call $leave)))" : ""}
        (if (i32.eq (local.get $code) (i32.const ${Frame.Clause}))
          (then (call $abandonClause (local.get $k))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Access}))
          (then (call $release (local.get $k))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Update}))
          (then (call $unlock (local.get $k))))
        (if (i32.eq (local.get $code) (i32.const ${Frame.Constant}))
          (then (call $discardConstant (local.get $k))))
        (local.set $k (call $parent (local.get $k)))
        (br $drop)))
  `;
}
