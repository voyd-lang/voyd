import type { Names } from "./contract.js";

/** Each compound display has a separate budget. Standalone JSON quoting
 * uses the same byte writer with no limit. */
export function formatBuffer(r: Names): string {
  return `
  (type $Display (struct
    (field $bytes (mut (ref $Bytes)))
    (field $used (mut i32))
    (field $remaining (mut i32))
    (field $last (mut i32))))

  (func $fmt.new (param $limit i32) (result (ref $Display))
    (struct.new $Display (array.new_default $Bytes (i32.const 64))
      (i32.const 0) (local.get $limit) (i32.const 0)))

  (func $fmt.finish (param $out (ref $Display)) (result eqref)
    (call $text (i32.const ${r.id("String")})
      (struct.get $Display $bytes (local.get $out)) (i32.const 0)
      (struct.get $Display $used (local.get $out))))

  (func $fmt.reserve (param $out (ref $Display)) (param $need i32)
    (local $old (ref $Bytes)) (local $next (ref $Bytes)) (local $size i32)
    (local.set $old (struct.get $Display $bytes (local.get $out)))
    (local.set $size (array.len (local.get $old)))
    (if (i32.le_u (local.get $need) (local.get $size)) (then (return)))
    (local.set $size (i32.shl (local.get $size) (i32.const 1)))
    (local.set $next (array.new_default $Bytes
      (select (local.get $need) (local.get $size)
        (i32.gt_u (local.get $need) (local.get $size)))))
    (array.copy $Bytes $Bytes (local.get $next) (i32.const 0)
      (local.get $old) (i32.const 0) (struct.get $Display $used (local.get $out)))
    (struct.set $Display $bytes (local.get $out) (local.get $next)))

  ;; -1 means unlimited. -2 means this argument was already abbreviated.
  (func $fmt.full (param $out (ref $Display)) (result i32)
    (i32.eq (struct.get $Display $remaining (local.get $out)) (i32.const -2)))

  (func $fmt.truncate (param $out (ref $Display)) (param $pos i32)
    (local $suffix eqref) (local $end i32)
    (local.set $suffix (call $literal (i32.const ${r.id("…")})))
    (local.set $end (i32.add (local.get $pos) (call $byteLen (local.get $suffix))))
    (call $fmt.reserve (local.get $out) (local.get $end))
    (call $copyBytes (struct.get $Display $bytes (local.get $out)) (local.get $pos)
      (local.get $suffix) (i32.const 0) (call $byteLen (local.get $suffix)))
    (struct.set $Display $used (local.get $out) (local.get $end))
    (struct.set $Display $remaining (local.get $out) (i32.const -2)))

  (func $fmt.byte (param $out (ref $Display)) (param $b i32)
    (local $pos i32) (local $left i32) (local $cost i32)
    (if (call $fmt.full (local.get $out)) (then (return)))
    (local.set $pos (struct.get $Display $used (local.get $out)))
    (local.set $left (struct.get $Display $remaining (local.get $out)))
    ;; Count UTF-16 code units on leading UTF-8 bytes. If an ellipsis would
    ;; replace half a surrogate pair, replace that entire scalar instead.
    (if (i32.and (i32.ge_s (local.get $left) (i32.const 0))
          (i32.ne (i32.and (local.get $b) (i32.const 192)) (i32.const 128)))
      (then
        (local.set $cost (i32.add (i32.const 1) (i32.ge_u (local.get $b) (i32.const 240))))
        (if (i32.lt_u (local.get $left) (local.get $cost))
          (then
            (call $fmt.truncate (local.get $out)
              (select (local.get $pos) (struct.get $Display $last (local.get $out)) (local.get $left)))
            (return)))
        (struct.set $Display $last (local.get $out) (local.get $pos))
        (struct.set $Display $remaining (local.get $out) (i32.sub (local.get $left) (local.get $cost)))))
    (call $fmt.reserve (local.get $out) (i32.add (local.get $pos) (i32.const 1)))
    (array.set $Bytes (struct.get $Display $bytes (local.get $out)) (local.get $pos) (local.get $b))
    (struct.set $Display $used (local.get $out) (i32.add (local.get $pos) (i32.const 1))))

  (func $fmt.append (param $out (ref $Display)) (param $v eqref)
    (local $n i32) (local $i i32)
    (local.set $n (call $byteLen (local.get $v)))
    (loop $more
      (if (i32.or (call $fmt.full (local.get $out)) (i32.ge_u (local.get $i) (local.get $n)))
        (then (return)))
      (call $fmt.byte (local.get $out) (call $byte (local.get $v) (local.get $i)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $more)))
  `;
}
