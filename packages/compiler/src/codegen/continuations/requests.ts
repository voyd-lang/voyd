import { OutcomeStatus, TaskStatus } from "@voyd-lang/lib/abi.js";
import type { Names } from "../wasm/contract.js";
import { Frame } from "./frames.js";

/** The public protocol always transfers control by returning from Wasm.
 * The host can keep an opaque request until its service finishes. Taking
 * the request severs references before running any more user code. */
export function requests(r: Names) {
  return `
    (type $Request (struct
      (field $owner eqref) (field $site i32)
      (field $args (mut eqref)) (field $top (mut eqref))
      (field $forked (mut i32)) (field $frames i32)))
    (global $owner (mut eqref) (ref.null eq))
    ${r.instrument ? "(global $paused (mut i32) (i32.const 0))" : ""}
    (func $request (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $f i32)
      (if (call $scope (local.get $k))
        (then (call $fail (local.get $s) (i32.const ${r.id("Cannot suspend within a synchronous callback")}))))
      (if (ref.is_null (global.get $owner)) (then (global.set $owner (call $vec (i32.const 0)))))
      ${
        r.instrument
          ? `
        (local.set $f (i32.sub (global.get $live) (global.get $paused)))
        (global.set $paused (global.get $live))`
          : ""
      }
      (global.set $active (ref.null eq))
      (struct.new $Request (global.get $owner) (local.get $s)
        (local.get $a) (local.get $k) (i32.const 0) (local.get $f)))

    (func $status (param $v eqref) (result i32)
      (if (i32.eqz (ref.test (ref $Request) (local.get $v)))
        (then (return (i32.const ${OutcomeStatus.Done}))))
      (if (result i32)
        (ref.is_null (struct.get $Request $args (ref.cast (ref $Request) (local.get $v))))
        (then (i32.const ${OutcomeStatus.Consumed})) (else (i32.const ${OutcomeStatus.Request}))))
    (func $liveRequest (param $request eqref) (result (ref $Request))
      (local $q (ref null $Request))
      (local.set $q (ref.cast (ref $Request) (local.get $request)))
      (if (i32.or (ref.is_null (struct.get $Request $args (local.get $q)))
          (i32.eqz (ref.eq (struct.get $Request $owner (local.get $q)) (global.get $owner))))
        (then (unreachable)))
      (ref.as_non_null (local.get $q)))
    (func $site (param $q eqref) (result i32)
      (struct.get $Request $site (call $liveRequest (local.get $q))))
    (func $args (param $q eqref) (result eqref)
      (struct.get $Request $args (call $liveRequest (local.get $q))))
    (func $pending (param $q eqref) (result i32)
      (local $k eqref) (local $n i32)
      (local.set $k (struct.get $Request $top (call $liveRequest (local.get $q))))
      (loop $count
        (if (ref.is_null (local.get $k)) (then (return (local.get $n))))
        (local.set $n (i32.add (local.get $n)
          (i32.eq (call $code (local.get $k)) (i32.const ${Frame.Clause}))))
        (local.set $k (call $parent (local.get $k)))
        (br $count))
      unreachable)
    (func $take (param $request eqref) (result eqref)
      (local $q (ref null $Request)) (local $k eqref)
      (local.set $q (call $liveRequest (local.get $request)))
      (local.set $k (struct.get $Request $top (local.get $q)))
      (struct.set $Request $args (local.get $q) (ref.null eq))
      (struct.set $Request $top (local.get $q) (ref.null eq))
      ${r.instrument ? "(global.set $paused (i32.sub (global.get $paused) (struct.get $Request $frames (local.get $q))))" : ""}
      (local.get $k))
    (func $resume (param $request eqref) (param $answer eqref) (result eqref)
      (local $s i32) (local $expected i32)
      ;; Reject malformed primitive replies before consuming the request.
      ;; Otherwise even an f64 box could be reinterpreted as an i32.
      (local.set $s (call $site (local.get $request)))
      (local.set $expected (i32.sub (call $siteReplyKind (local.get $s)) (i32.const 1)))
      (if (i32.ge_s (local.get $expected) (i32.const 0))
        (then
          (if (i32.ne (call $kind (local.get $answer)) (local.get $expected)) (then unreachable))
          (if (i32.ne (call $type (local.get $answer)) (call $siteType (local.get $s))) (then unreachable))))
      (return_call $go (call $take (local.get $request)) (local.get $answer)))
    (func $cancel (param $request eqref)
      (call $unwind (call $take (local.get $request)) (ref.null eq)))

    (func $fork (param $request eqref) (result eqref)
      (local $q (ref null $Request)) (local $op i32) (local $fn eqref)
      (local.set $q (call $liveRequest (local.get $request)))
      (local.set $op (call $siteOperation (struct.get $Request $site (local.get $q))))
      (if (i32.and (i32.ne (local.get $op) (i32.const ${r.id("task_spawn")}))
                   (i32.ne (local.get $op) (i32.const ${r.id("task_detach")})))
        (then (unreachable)))
      (if (struct.get $Request $forked (local.get $q)) (then (unreachable)))
      (struct.set $Request $forked (local.get $q) (i32.const 1))
      (local.set $fn (call $at (struct.get $Request $args (local.get $q)) (i32.const 0)))
      (return_call $invoke (local.get $fn) (call $vec (i32.const 0))
        (call $inherit (call $handlers (struct.get $Request $top (local.get $q)))
          (call $result (call $target (local.get $fn))))))
    (func $taskResult (param $s i32) (param $status i32) (param $v eqref) (result eqref)
      (if (i32.eq (local.get $status) (i32.const ${TaskStatus.Ok}))
        (then (return (call $ok (local.get $s)
          (if (result eqref) (ref.is_null (local.get $v))
            (then (call $unit (i32.const ${r.id("Unit")}))) (else (call $copy (local.get $v))))))))
      (if (i32.eq (local.get $status) (i32.const ${TaskStatus.Error}))
        (then (return (call $err (local.get $s)
          (call $record1 (i32.const ${r.id("TaskError")}) (i32.const ${r.id("message")}) (local.get $v))))))
      (if (i32.ne (local.get $status) (i32.const ${TaskStatus.Cancelled})) (then (unreachable)))
      (call $unit (i32.const ${r.id("Cancelled")})))
  `;
}
