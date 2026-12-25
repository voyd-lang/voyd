import { Kind, type Names } from "../wasm/contract.js";
import { Frame } from "./frames.js";
import { Scope } from "./guards.js";

export function handlers(r: Names): string {
  return `
    (type $Delimiter (struct (field $callbacks eqref) (field $exit eqref)
      (field $child i32) (field $access (ref $Ints))))
    (func $delimiter (param $p eqref) (result (ref $Delimiter))
      (ref.cast (ref $Delimiter) (call $env (local.get $p))))
    (func $callbacks (param $p eqref) (result eqref)
      (struct.get $Delimiter $callbacks (call $delimiter (local.get $p))))
    (func $control.prompt (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (return_call $startBody (local.get $s) (local.get $a) (local.get $k) (i32.const ${Frame.Prompt})))
    (func $control.with (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (return_call $startBody (local.get $s) (local.get $a) (local.get $k) (i32.const ${Frame.Installed})))
    (func $startBody (param $s i32) (param $a eqref) (param $k eqref) (param $code i32) (result eqref)
      (return_call $invoke (call $at (local.get $a) (i32.const 0)) (call $vec (i32.const 0))
        (call $pushFrame (local.get $k) (local.get $code) (local.get $s)
          (struct.new $Delimiter (local.get $a) (local.get $k) (i32.const 0)
            (array.new_default $Ints (i32.const 1))))))

    (func $control.perform (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $op i32) (local $p eqref) (local $site i32) (local $i i32) (local $fn eqref)
      (local.set $op (call $siteOp (local.get $s)))
      (local.set $p (call $handlers (local.get $k)))
      (block $found
        (loop $lookup
          (if (ref.is_null (local.get $p))
            (then (return_call $request (local.get $s) (local.get $a) (local.get $k))))
          (local.set $site (call $pc (local.get $p)))
          (local.set $i (i32.const 0))
          (block $miss (loop $scan
            (br_if $miss (i32.ge_u (local.get $i) (call $siteCount (local.get $site))))
            (br_if $found (i32.eq (local.get $op) (call $siteField (local.get $site) (local.get $i))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $scan)))
          (local.set $p (call $outer (local.get $p)))
          (br $lookup)))
      (local.set $fn (call $at (call $callbacks (local.get $p)) (i32.add (local.get $i) (i32.const 1))))
      (if (i32.eq (call $code (local.get $p)) (i32.const ${Frame.Installed}))
        (then (return_call $installed (local.get $s) (local.get $a)
          (local.get $k) (local.get $p) (local.get $fn))))
      (return_call $clause (local.get $s) (local.get $a)
        (local.get $k) (local.get $p) (local.get $fn)))
    ${installed(r)}
    ${clauses(r)}
    ${exits(r)}
  `;
}

function installed(r: Names): string {
  // A positive count denotes the number of readers. -1 is the sole writer.
  return `
    (func $installed (param $s i32) (param $a eqref) (param $k eqref)
      (param $p eqref) (param $fn eqref) (result eqref)
      (local $access (ref null $Ints)) (local $count i32) (local $delta i32)
      (local.set $access (struct.get $Delimiter $access (call $delimiter (local.get $p))))
      (local.set $count (array.get $Ints (local.get $access) (i32.const 0)))
      (if (i32.or (i32.lt_s (local.get $count) (i32.const 0))
        (i32.and (i32.ne (local.get $count) (i32.const 0)) (call $siteMutable (local.get $s))))
        (then (call $fail (local.get $s) (i32.const ${r.id("Conflicting access to an installed receiver")}))))
      (local.set $delta (select (i32.const -1) (i32.const 1) (call $siteMutable (local.get $s))))
      (array.set $Ints (local.get $access) (i32.const 0) (i32.add (local.get $count) (local.get $delta)))
      (return_call $invoke (local.get $fn) (local.get $a)
        (call $pushFrame (local.get $k) (i32.const ${Frame.Access}) (local.get $delta) (local.get $access))))
    (func $release (param $k eqref)
      (local $access (ref null $Ints))
      (local.set $access (ref.cast (ref $Ints) (call $env (local.get $k))))
      (array.set $Ints (local.get $access) (i32.const 0)
        (i32.sub (array.get $Ints (local.get $access) (i32.const 0)) (call $pc (local.get $k)))))
  `;
}

/** Before resume the clause owns the suspended body as its parent, so a
 * single walk can cancel everything. On the first resume, splice the
 * clause's remaining work between the prompt and its previous destination:
 *
 *   clause -> C -> body -> P -> caller
 *   body   -> P -> clause -> C -> caller
 *
 * The original prompt stays on the resumed body. A second operation can
 * therefore resume another time, but each individual C is one-shot. */
function clauses(r: Names): string {
  return `
    (type $Token (struct (field $prompt (mut eqref)) (field $owner (mut eqref)) (field $used (mut i32))))
    (func $token (param $v eqref) (result (ref $Token))
      (ref.cast (ref $Token) (call $data (local.get $v))))
    (func $clause (param $s i32) (param $a eqref) (param $k eqref)
      (param $p eqref) (param $fn eqref) (result eqref)
      (local $handle eqref) (local $frame eqref) (local $kind i32)
      (local.set $kind (i32.const ${Frame.Tail}))
      (if (call $siteResume (local.get $s)) (then
        (call $checkAnswer (local.get $s) (local.get $p))
        (local.set $kind (i32.const ${Frame.Clause}))
        (local.set $handle (call $obj (i32.const ${Kind.Continuation}) (i32.const ${r.id("$continuation")})
          (struct.new $Token (local.get $p) (ref.null eq) (i32.const 0))))))
      (local.set $frame (struct.new $Frame (local.get $k) (local.get $kind)
        (local.get $s) (local.get $handle) (call $outer (local.get $p)) (call $scope (local.get $k))))
      (if (ref.is_null (local.get $handle)) (then) (else
        (struct.set $Token $owner (call $token (local.get $handle)) (local.get $frame))))
      (return_call $invoke (local.get $fn)
        (call $join (array.new_fixed $Vec 1 (local.get $handle)) (local.get $a) (i32.const 0))
        (local.get $frame)))

    (func $control.resume (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $token (ref null $Token)) (local $frame eqref) (local $p eqref)
      (local $body eqref) (local $answer eqref)
      (local.set $token (call $token (call $at (local.get $a) (i32.const 0))))
      (local.set $frame (struct.get $Token $owner (local.get $token)))
      (if (i32.or (ref.is_null (local.get $frame)) (struct.get $Token $used (local.get $token)))
        (then (call $fail (local.get $s) (i32.const ${r.id("Continuation is no longer active")}))))
      (if (i32.and (call $scope (local.get $k)) (i32.const ${Scope.Edit}))
        (then (call $fail (local.get $s) (i32.const ${r.id("Cannot suspend within an exclusive collection update")}))))
      (if (i32.and (call $scope (local.get $k)) (i32.const ${Scope.Update}))
        (then (call $fail (local.get $s) (i32.const ${r.id("Cannot suspend within an exclusive shared update")}))))
      (if (i32.gt_u (call $len (local.get $a)) (i32.const 1))
        (then (local.set $answer (call $at (local.get $a) (i32.const 1)))))
      (struct.set $Token $used (local.get $token) (i32.const 1))
      (local.set $p (struct.get $Token $prompt (local.get $token)))
      ;; A consumed token must not keep the frame chain alive through a
      ;; back edge, including on reference-counted WasmGC implementations.
      (call $abandonClause (local.get $frame))
      (local.set $body (call $parent (local.get $frame)))
      ;; The final operation of a clause can reuse the original prompt.
      (if (ref.eq (local.get $frame) (local.get $k))
        (then (return_call $resumeState (local.get $body) (local.get $answer))))
      (call $connect (local.get $frame) (call $parent (local.get $p)))
      (call $connect (local.get $p) (local.get $k))
      (return_call $resumeState (local.get $body) (local.get $answer)))

    (func $abandonClause (param $k eqref)
      (local $token (ref null $Token))
      (local.set $token (call $token (call $env (local.get $k))))
      (struct.set $Token $owner (local.get $token) (ref.null eq))
      (struct.set $Token $prompt (local.get $token) (ref.null eq)))
    (func $finishClause (param $k eqref) (result eqref)
      (local $token (ref null $Token)) (local $next eqref)
      (local.set $token (call $token (call $env (local.get $k))))
      (if (struct.get $Token $used (local.get $token))
        (then (return (call $parent (local.get $k)))))
      (local.set $next (call $parent (struct.get $Token $prompt (local.get $token))))
      (call $abandonClause (local.get $k))
      (call $unwind (call $parent (local.get $k)) (local.get $next))
      (local.get $next))
  `;
}

function exits(r: Names) {
  return `
    (func $control.escape (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $p eqref) (local $next eqref) (local $value eqref)
      (local.set $p (call $handlers (local.get $k)))
      (block $found (loop $lookup
        (if (ref.is_null (local.get $p)) (then (unreachable)))
        (br_if $found (i32.eq (call $siteName (call $pc (local.get $p))) (i32.const ${r.id("delimited")})))
        (local.set $p (call $outer (local.get $p)))
        (br $lookup)))
      (local.set $next (struct.get $Delimiter $exit (call $delimiter (local.get $p))))
      (call $unwind (local.get $k) (local.get $next))
      (if (call $len (local.get $a)) (then (local.set $value (call $at (local.get $a) (i32.const 0)))))
      (return_call $resumeState (local.get $next)
        (call $obj (i32.const ${Kind.Escape}) (call $siteName (local.get $s)) (local.get $value))))
    (func $op.is_escape (param $s i32) (param $a eqref) (result eqref)
      (local $v eqref)
      (local.set $v (call $at (local.get $a) (i32.const 0)))
      (call $box.bool (i32.and (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Escape}))
        (i32.eq (call $type (local.get $v)) (call $siteName (local.get $s))))))
    (func $op.escape_value (param $s i32) (param $a eqref) (result eqref)
      (local $v eqref)
      (local.set $v (call $at (local.get $a) (i32.const 0)))
      (if (result eqref) (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Escape}))
        (then (call $data (local.get $v))) (else (local.get $v))))
  `;
}
