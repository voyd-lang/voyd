import type { Names } from "./contract.js";

/** Only conversion from opaque bytes needs validation. A string or its
 * slices can then count scalar starts and skip continuation bytes directly. */
export function utf8(r: Names): string {
  return `
    (func $utf8.cont (param $b i32) (result i32)
      (i32.eq (i32.and (local.get $b) (i32.const 0xc0)) (i32.const 0x80)))

    (func $op.string_rune_len (param $s i32) (param $a eqref) (result eqref)
      (local $x eqref) (local $i i32) (local $count i32)
      (local.set $x (call $at (local.get $a) (i32.const 0)))
      (local.set $i (call $byteLen (local.get $x)))
      (block $done
        (loop $next
          (br_if $done (i32.eqz (local.get $i)))
          (local.set $i (i32.sub (local.get $i) (i32.const 1)))
          (local.set $count (i32.add (local.get $count)
            (i32.eqz (call $utf8.cont (call $byte (local.get $x) (local.get $i))))))
          (br $next)))
      (call $box.i32 (local.get $count)))

    (func $utf8.advance (param $s i32) (param $x eqref) (param $i i32) (param $n i32) (result i32)
      (local $end i32)
      (local.set $end (call $byteLen (local.get $x)))
      (block $done
        (loop $next
          (br_if $done (i32.eqz (local.get $n)))
          (if (i32.gt_u (local.get $n) (i32.sub (local.get $end) (local.get $i)))
            (then (call $fail (local.get $s) (i32.const ${r.id("String slice out of bounds")}))))
          (loop $skip
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $skip (call $utf8.cont (call $byte (local.get $x) (local.get $i)))))
          (local.set $n (i32.sub (local.get $n) (i32.const 1)))
          (br $next)))
      (local.get $i))

    (func $op.string_slice (param $s i32) (param $a eqref) (result eqref)
      (local $x eqref) (local $start i32) (local $end i32)
      (local.set $x (call $at (local.get $a) (i32.const 0)))
      (local.set $start (call $utf8.advance (local.get $s) (local.get $x) (i32.const 0)
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1)))))
      (local.set $end (call $utf8.advance (local.get $s) (local.get $x) (local.get $start)
        (call $unbox.i32 (call $at (local.get $a) (i32.const 2)))))
      (call $text.view (call $siteType (local.get $s)) (local.get $x)
        (local.get $start) (i32.sub (local.get $end) (local.get $start))))

    (func $text.sliceBytes (param $s i32) (param $a eqref) (param $checkUtf8 i32) (result eqref)
      (call $text.byteRange (local.get $s) (call $siteType (local.get $s))
        (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1)))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 2)))
        (local.get $checkUtf8)))

    (func $text.byteRange (param $s i32) (param $type i32) (param $x eqref)
        (param $start i32) (param $n i32) (param $checkUtf8 i32) (result eqref)
      (local $end i32)
      (local.set $end (call $byteLen (local.get $x)))
      ;; Compare each operand before adding them so a wrapped sum never passes.
      (if (i32.or (i32.gt_u (local.get $start) (local.get $end))
            (i32.gt_u (local.get $n) (i32.sub (local.get $end) (local.get $start))))
        (then (call $fail (local.get $s) (i32.const ${r.id("Slice out of bounds")}))))
      (if (local.get $checkUtf8)
        (then
          (if (i32.or
                (call $utf8.cont (call $byte (local.get $x) (local.get $start)))
                (call $utf8.cont (call $byte (local.get $x) (i32.add (local.get $start) (local.get $n)))))
            (then (call $fail (local.get $s) (i32.const ${r.id("String byte slice splits a UTF-8 character")}))))))
      (call $text.view (local.get $type) (local.get $x) (local.get $start) (local.get $n)))

    (func $op.string_slice_bytes (param $s i32) (param $a eqref) (result eqref)
      (call $text.sliceBytes (local.get $s) (local.get $a) (i32.const 1)))

    ${validateBytes}

    (func $op.string_from_utf8 (param $s i32) (param $a eqref) (result eqref)
      (local $bytes eqref)
      (local.set $bytes (call $at (local.get $a) (i32.const 0)))
      (if (call $utf8.valid (local.get $bytes))
        (then (return (call $ok (local.get $s)
          (call $text.cast (i32.const ${r.id("String")}) (local.get $bytes))))))
      (call $err (local.get $s)
        (call $record1
          (call $typeArg (call $variant (call $siteType (local.get $s)) (i32.const ${r.id("Err")})) (i32.const 0))
          (i32.const ${r.id("message")}) (call $literal (i32.const ${r.id("Invalid UTF-8")})))))
  `;
}

const validateBytes = `
  (func $utf8.valid (param $x eqref) (result i32)
    (local $end i32) (local $i i32) (local $b i32)
    (local $remaining i32) (local $low i32) (local $high i32)
    (local.set $end (call $byteLen (local.get $x)))
    (block $done
      (loop $next
        (br_if $done (i32.eq (local.get $i) (local.get $end)))
        (local.set $b (call $byte (local.get $x) (local.get $i)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (if (local.get $remaining)
          (then
            (if (i32.or (i32.lt_u (local.get $b) (local.get $low)) (i32.gt_u (local.get $b) (local.get $high)))
              (then (return (i32.const 0))))
            (local.set $remaining (i32.sub (local.get $remaining) (i32.const 1)))
            (local.set $low (i32.const 0x80))
            (local.set $high (i32.const 0xbf))
            (br $next)))
        (br_if $next (i32.lt_u (local.get $b) (i32.const 0x80)))
        (if (i32.or (i32.lt_u (local.get $b) (i32.const 0xc2)) (i32.gt_u (local.get $b) (i32.const 0xf4)))
          (then (return (i32.const 0))))
        (local.set $remaining (i32.add (i32.const 1)
          (i32.add (i32.ge_u (local.get $b) (i32.const 0xe0)) (i32.ge_u (local.get $b) (i32.const 0xf0)))))
        ;; Restrict the first continuation after these four leads to exclude
        ;; overlong encodings, UTF-16 surrogates and values above U+10FFFF.
        (local.set $low (i32.const 0x80))
        (local.set $high (i32.const 0xbf))
        (if (i32.eq (local.get $b) (i32.const 0xe0)) (then (local.set $low (i32.const 0xa0))))
        (if (i32.eq (local.get $b) (i32.const 0xed)) (then (local.set $high (i32.const 0x9f))))
        (if (i32.eq (local.get $b) (i32.const 0xf0)) (then (local.set $low (i32.const 0x90))))
        (if (i32.eq (local.get $b) (i32.const 0xf4)) (then (local.set $high (i32.const 0x8f))))
        (br $next)))
    (i32.eqz (local.get $remaining)))
`;
