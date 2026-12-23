import type { Names } from "../wasm/contract.js";
import { Frame } from "./frames.js";

/** The opaque state held by a request is the current frame chain. A child
 * inherits its visible handlers and a new return destination. */
export function requests(r: Names) {
  return `
    (func $request (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (if (call $scope (local.get $k))
        (then (call $fail (local.get $s) (i32.const ${r.id("Cannot suspend within a synchronous callback")}))))
      (global.set $active (ref.null eq))
      (return_call $makeRequest (local.get $s) (local.get $a) (local.get $k)))
    (func $cancelState (param $k eqref)
      (call $unwind (local.get $k) (ref.null eq)))
    (func $pendingClauses (param $k eqref) (result i32)
      (local $n i32)
      (loop $count
        (if (ref.is_null (local.get $k)) (then (return (local.get $n))))
        (local.set $n (i32.add (local.get $n)
          (i32.eq (call $code (local.get $k)) (i32.const ${Frame.Clause}))))
        (local.set $k (call $parent (local.get $k)))
        (br $count))
      unreachable)
    (func $forkState (param $k eqref) (param $fn eqref) (result eqref)
      (return_call $invoke (local.get $fn) (call $vec (i32.const 0))
        (call $inherit (call $handlers (local.get $k))
          (call $result (call $target (local.get $fn))))))
  `;
}
