import type { Names } from "../wasm/contract.js";
import { Frame } from "./frames.js";

/** A task inherits the visible handlers only. Installed receivers and their
 * access counters are shared. Prompt clauses get new lexical cells with
 * aliases preserved within the child. No return edge leads into its parent. */
export function inheritance(r: Names): string {
  return `
    (type $Binding (struct (field $source eqref) (field $local eqref) (field $next eqref)))
    (func $snapshotPlace (param $map eqref) (param $source eqref) (result eqref)
      (local $head eqref) (local $p eqref) (local $value eqref)
      (local.set $head (call $at (local.get $map) (i32.const 0)))
      (local.set $p (local.get $head))
      (block $new (loop $lookup
        (br_if $new (ref.is_null (local.get $p)))
        (if (ref.eq (struct.get $Binding $source (ref.cast (ref $Binding) (local.get $p))) (local.get $source))
          (then (return (struct.get $Binding $local (ref.cast (ref $Binding) (local.get $p))))))
        (local.set $p (struct.get $Binding $next (ref.cast (ref $Binding) (local.get $p))))
        (br $lookup)))
      (local.set $value (call $cell (call $copy (call $read (local.get $source)))))
      (call $put (local.get $map) (i32.const 0)
        (struct.new $Binding (local.get $source) (local.get $value) (local.get $head)))
      (local.get $value))

    (func $snapshotClause (param $fn eqref) (param $map eqref) (result eqref)
      (local $target i32) (local $source eqref) (local $out eqref)
      (local $v eqref) (local $i i32)
      (local.set $target (call $target (local.get $fn)))
      (local.set $source (call $captures (local.get $fn)))
      (local.set $out (call $vec (call $len (local.get $source))))
      (block $done (loop $copy
        (br_if $done (i32.ge_u (local.get $i) (call $len (local.get $source))))
        (local.set $v (call $at (local.get $source) (local.get $i)))
        (if (i32.eq (call $param (local.get $target) (local.get $i)) (i32.const ${r.id("$place")}))
          (then (local.set $v (call $snapshotPlace (local.get $map) (local.get $v)))))
        (call $put (local.get $out) (local.get $i) (local.get $v))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $copy)))
      (call $closure (local.get $target) (local.get $out)))

    (func $inheritCallbacks (param $p eqref) (param $map eqref) (result eqref)
      (local $a eqref) (local $out eqref) (local $i i32) (local $fn eqref)
      (local.set $a (call $callbacks (local.get $p)))
      (local.set $out (call $vec (call $len (local.get $a))))
      ;; Only the signature of the original body is needed by the child.
      (call $put (local.get $out) (i32.const 0) (call $closure
        (call $target (call $at (local.get $a) (i32.const 0))) (call $vec (i32.const 0))))
      (local.set $i (i32.const 1))
      (block $done (loop $next
        (br_if $done (i32.ge_u (local.get $i) (call $len (local.get $a))))
        (local.set $fn (call $at (local.get $a) (local.get $i)))
        (if (i32.eq (call $code (local.get $p)) (i32.const ${Frame.Prompt}))
          (then (local.set $fn (call $snapshotClause (local.get $fn) (local.get $map)))))
        (call $put (local.get $out) (local.get $i) (local.get $fn))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next)))
      (local.get $out))

    (func $inherit (param $p eqref) (param $result i32) (result eqref)
      (local $list eqref) (local $k eqref) (local $map eqref)
      (if (ref.is_null (local.get $p)) (then (return (ref.null eq))))
      (local.set $map (call $vec (i32.const 1)))
      (loop $reverse
        (local.set $list (array.new_fixed $Vec 2 (local.get $p) (local.get $list)))
        (local.set $p (call $outer (local.get $p)))
        (br_if $reverse (i32.eqz (ref.is_null (local.get $p)))))
      (loop $push
        (local.set $p (call $at (local.get $list) (i32.const 0)))
        (local.set $k (call $pushFrame (local.get $k) (call $code (local.get $p)) (call $pc (local.get $p))
          (struct.new $Delimiter (call $inheritCallbacks (local.get $p) (local.get $map))
            (local.get $k) (local.get $result)
            (struct.get $Delimiter $access (call $delimiter (local.get $p))))))
        (local.set $list (call $at (local.get $list) (i32.const 1)))
        (br_if $push (i32.eqz (ref.is_null (local.get $list)))))
      (local.get $k))

    (func $checkAnswer (param $s i32) (param $p eqref)
      (local $child i32) (local $expected i32) (local $msg eqref)
      (local.set $child (struct.get $Delimiter $child (call $delimiter (local.get $p))))
      (if (i32.eqz (local.get $child)) (then (return)))
      (local.set $expected (call $result (call $target
        (call $at (call $callbacks (local.get $p)) (i32.const 0)))))
      (if (i32.eq (call $canonical (local.get $child)) (call $canonical (local.get $expected)))
        (then (return)))
      (local.set $msg (call $concat (call $literal (i32.const ${r.id("Inherited handler for ")}))
        (call $literal (call $siteLabel (local.get $s)))))
      (local.set $msg (call $concat (local.get $msg) (call $literal (i32.const ${r.id(" expects ")}))))
      (local.set $msg (call $concat (local.get $msg) (call $literal (local.get $expected))))
      (local.set $msg (call $concat (local.get $msg) (call $literal (i32.const ${r.id(", but the child returns ")}))))
      (local.set $msg (call $concat (local.get $msg) (call $literal (local.get $child))))
      (call $panic (local.get $s) (call $concat (local.get $msg)
        (call $literal (i32.const ${r.id(". Install the handler inside the child.")})))))
  `;
}
