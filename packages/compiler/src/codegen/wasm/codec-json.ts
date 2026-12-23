import type { Names } from "./contract.js";

export function codecJson(r: Names): string {
  return `
    ;; Nineteen decimal digits fit an unsigned i64. Check the signed limit
    ;; before negation, so the minimum negative value remains representable.
    (func $codec.integer (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref) (result eqref)
      (local $n i64) (local $i i32) (local $size i32) (local $digit i32) (local $neg i32)
      (local.set $size (call $byteLen (local.get $v)))
      (block $invalid
        (br_if $invalid (i32.eqz (local.get $size)))
        (local.set $neg (i32.eq (call $byte (local.get $v) (i32.const 0)) (i32.const 45)))
        (local.set $i (local.get $neg))
        (br_if $invalid (i32.eq (local.get $size) (local.get $i)))
        (br_if $invalid (i32.gt_u (i32.sub (local.get $size) (local.get $i)) (i32.const 19)))
        (loop $digits
          (local.set $digit (i32.sub (call $byte (local.get $v) (local.get $i)) (i32.const 48)))
          (br_if $invalid (i32.gt_u (local.get $digit) (i32.const 9)))
          (local.set $n (i64.add (i64.mul (local.get $n) (i64.const 10))
            (i64.extend_i32_u (local.get $digit))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br_if $digits (i32.lt_u (local.get $i) (local.get $size))))
        (if (i64.gt_u (local.get $n) (i64.add (i64.const 9223372036854775807)
              (i64.extend_i32_u (local.get $neg))))
          (then (return (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")})
            (local.get $p) (call $literal (i32.const ${r.id("i64")})) (local.get $v)))))
        (return (call $box.i64 (select (i64.sub (i64.const 0) (local.get $n))
          (local.get $n) (local.get $neg)))))
      (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")}) (local.get $p)
        (call $literal (i32.const ${r.id("a signed decimal integer")}))
        (call $literal (i32.const ${r.id("string")}))))

    ${base64(r)}
  `;
}

function base64(r: Names): string {
  return `
    ;; Values 0-63 are digits. Padding and invalid bytes have distinct tags.
    (func $codec.digit (param $n i32) (result i32)
      (if (i32.lt_u (i32.sub (local.get $n) (i32.const 65)) (i32.const 26))
        (then (return (i32.sub (local.get $n) (i32.const 65)))))
      (if (i32.lt_u (i32.sub (local.get $n) (i32.const 97)) (i32.const 26))
        (then (return (i32.sub (local.get $n) (i32.const 71)))))
      (if (i32.lt_u (i32.sub (local.get $n) (i32.const 48)) (i32.const 10))
        (then (return (i32.add (local.get $n) (i32.const 4)))))
      (if (i32.eq (local.get $n) (i32.const 43)) (then (return (i32.const 62))))
      (if (i32.eq (local.get $n) (i32.const 47)) (then (return (i32.const 63))))
      (select (i32.const 64) (i32.const -1) (i32.eq (local.get $n) (i32.const 61))))

    (func $codec.base64 (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref) (result eqref)
      (local $size i32) (local $i i32) (local $pos i32) (local $out (ref $Bytes))
      (local $a i32) (local $b i32) (local $x i32) (local $y i32)
      (local $expected i32)
      (local.set $size (call $byteLen (local.get $v)))
      (local.set $expected (i32.const ${r.id("canonical base64")}))
      (block $invalid
        (br_if $invalid (i32.and (local.get $size) (i32.const 3)))
        (local.set $out (array.new_default $Bytes
          (i32.mul (i32.shr_u (local.get $size) (i32.const 2)) (i32.const 3))))
        (block $done (loop $more
          (br_if $done (i32.eq (local.get $i) (local.get $size)))
          ${["a", "b", "x", "y"]
            .map(
              (name, offset) => `
          (local.set $${name} (call $codec.digit (call $byte (local.get $v)
            (i32.add (local.get $i) (i32.const ${offset})))))`,
            )
            .join("")}
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (local.set $expected (i32.const ${r.id("base64")}))
          (br_if $invalid (i32.gt_u (i32.or (local.get $a) (local.get $b)) (i32.const 63)))
          (br_if $invalid (i32.gt_u (local.get $x) (i32.const 64)))
          (br_if $invalid (i32.gt_u (local.get $y) (i32.const 64)))
          (array.set $Bytes (local.get $out) (local.get $pos)
            (i32.or (i32.shl (local.get $a) (i32.const 2)) (i32.shr_u (local.get $b) (i32.const 4))))
          (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
          (if (i32.eq (local.get $x) (i32.const 64)) (then
            (br_if $invalid (i32.ne (local.get $i) (local.get $size)))
            (br_if $invalid (i32.ne (local.get $y) (i32.const 64)))
            (local.set $expected (i32.const ${r.id("canonical base64")}))
            (br_if $invalid (i32.and (local.get $b) (i32.const 15)))
            (br $done)))
          (array.set $Bytes (local.get $out) (local.get $pos)
            (i32.or (i32.shl (local.get $b) (i32.const 4)) (i32.shr_u (local.get $x) (i32.const 2))))
          (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
          (if (i32.eq (local.get $y) (i32.const 64)) (then
            (br_if $invalid (i32.ne (local.get $i) (local.get $size)))
            (local.set $expected (i32.const ${r.id("canonical base64")}))
            (br_if $invalid (i32.and (local.get $x) (i32.const 3)))
            (br $done)))
          (array.set $Bytes (local.get $out) (local.get $pos)
            (i32.or (i32.shl (local.get $x) (i32.const 6)) (local.get $y)))
          (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
          (br $more)))
        (return (call $text (i32.const ${r.id("Bytes")}) (local.get $out)
          (i32.const 0) (local.get $pos))))
      (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")}) (local.get $p)
        (call $literal (local.get $expected)) (call $literal (i32.const ${r.id("string")}))))
  `;
}
