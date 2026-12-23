import { OutcomeStatus, TaskStatus } from "@voyd-lang/lib/abi.js";
import type { Names } from "./contract.js";

/** The public protocol always transfers control by returning from Wasm.
 * The host can keep an opaque request until its service finishes. Taking
 * the request severs references before running any more user code.
 * The state handle belongs to the selected continuation backend. Only
 * that backend may inspect it, even when starting a child task. */
export function outcomes(r: Names) {
  return `
    (type $Request (struct
      (field $owner eqref) (field $site i32)
      (field $args (mut eqref)) (field $state (mut eqref))
      (field $forked (mut i32)) ${r.instrument ? "(field $frames i32)" : ""}))
    (global $owner (mut eqref) (ref.null eq))
    (func $makeRequest (param $s i32) (param $a eqref) (param $state eqref) (result eqref)
      ${r.instrument ? "(local $f i32)" : ""}
      (if (ref.is_null (global.get $owner)) (then (global.set $owner (call $vec (i32.const 0)))))
      ${
        r.instrument
          ? `
        (local.set $f (i32.sub (global.get $live) (global.get $paused)))
        (global.set $paused (global.get $live))`
          : ""
      }
      (struct.new $Request (global.get $owner) (local.get $s)
        (local.get $a) (local.get $state) (i32.const 0) ${r.instrument ? "(local.get $f)" : ""}))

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
      (call $pendingClauses (struct.get $Request $state (call $liveRequest (local.get $q)))))
    (func $take (param $request eqref) (result eqref)
      (local $q (ref null $Request)) (local $state eqref)
      (local.set $q (call $liveRequest (local.get $request)))
      (local.set $state (struct.get $Request $state (local.get $q)))
      (struct.set $Request $args (local.get $q) (ref.null eq))
      (struct.set $Request $state (local.get $q) (ref.null eq))
      ${r.instrument ? "(global.set $paused (i32.sub (global.get $paused) (struct.get $Request $frames (local.get $q))))" : ""}
      (local.get $state))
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
      (return_call $resumeState (call $take (local.get $request)) (local.get $answer)))
    (func $cancel (param $request eqref)
      (call $cancelState (call $take (local.get $request))))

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
      (return_call $forkState (struct.get $Request $state (local.get $q)) (local.get $fn)))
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
