import type { Names } from "./contract.js";

/** A panic leaves an explicit marker. An unrelated Wasm trap must never
 * become a language error. The embedder drains the marker before reentry. */
export function panics(r: Names, hasRuntime: boolean) {
  r.id("panic");
  r.id("Integer overflow");
  r.id("Integer division by zero");
  const reset = hasRuntime
    ? "(call $abortActive)"
    : r.instrument
      ? "(global.set $live (i32.const 0))"
      : "";
  return `
    (global $error.site (mut i32) (i32.const -1))
    (global $error.text (mut eqref) (ref.null eq))
    (func $panicSite (result i32) (global.get $error.site))
    (func $panicMessage (result eqref) (global.get $error.text))
    (func $resetPanic
      ${reset}
      (global.set $error.site (i32.const -1))
      (global.set $error.text (ref.null eq)))
    (func $panic (param $s i32) (param $msg eqref)
      (global.set $error.site (local.get $s))
      (global.set $error.text (local.get $msg))
      (unreachable))
    (func $fail (param $s i32) (param $name i32)
      (call $panic (local.get $s) (call $literal (local.get $name))))
  `;
}

export function assertions(r: Names) {
  return `
    (func $op.assert (param $s i32) (param $a eqref) (result eqref)
      (local $msg eqref)
      (if (i32.eqz (call $unbox.bool (call $at (local.get $a) (i32.const 0))))
        (then
          (if (i32.gt_u (call $len (local.get $a)) (i32.const 1))
            (then
              (local.set $msg (call $at (local.get $a) (i32.const 1)))
              (if (call $byteLen (local.get $msg))
                (then (call $panic (local.get $s)
                  (call $concat (call $literal (i32.const ${r.id("Assertion failed: ")})) (local.get $msg)))))))
          (call $fail (local.get $s) (i32.const ${r.id("Assertion failed")}))))
      (ref.null eq))
    (func $op.panic_message (param $s i32) (param $a eqref) (result eqref)
      (call $panic (local.get $s) (call $at (local.get $a) (i32.const 0)))
      (unreachable))
  `;
}
