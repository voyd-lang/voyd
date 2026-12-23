import type { Names } from "./contract.js";

/**
 * Shortest round-trip decimal by exact digit generation (Dragon4).
 * Track the distances to both midpoints between neighboring binary64s.
 * Stop at the first decimal place where rounding in at least one direction
 * stays between the midpoints. If both are allowed, pick the nearer value,
 * breaking ties with the even decimal digit.
 */
export function decimalWriter(r: Names): string {
  return `
(func $formatFloat (param $value f64) (result eqref)
  (local $negative i32) (local $bits i64) (local $biased i32) (local $m i64)
  (if (f64.ne (local.get $value) (local.get $value))
    (then (return (call $literal (i32.const ${r.id("NaN")})))))
  (local.set $negative (f64.lt (local.get $value) (f64.const 0)))
  (if (f64.eq (f64.abs (local.get $value)) (f64.const inf))
    (then (return (call $literal (select (i32.const ${r.id("-Infinity")})
      (i32.const ${r.id("Infinity")}) (local.get $negative))))))
  ;; Integers with a spacing of at most one have an exact shortest spelling.
  (if (i32.and (f64.lt (f64.abs (local.get $value)) (f64.const 9007199254740992))
      (f64.eq (f64.trunc (local.get $value)) (local.get $value)))
    (then (return (call $formatInt (i64.trunc_f64_s (local.get $value))))))
  (local.set $bits (i64.reinterpret_f64 (f64.abs (local.get $value))))
  (local.set $biased (i32.wrap_i64 (i64.shr_u (local.get $bits) (i64.const 52))))
  (local.set $m (i64.and (local.get $bits) (i64.const 0xfffffffffffff)))
  (if (local.get $biased)
    (then (local.set $m (i64.or (local.get $m) (i64.const 0x10000000000000))))
    (else (local.set $biased (i32.const 1))))
  (call $fp.shortest (local.get $m)
    (i32.sub (local.get $biased) (i32.const 1075)) (local.get $negative)))

${shortest}
${render(r)}
`;
}

const shortest = `
(func $fp.shortest (param $m i64) (param $e i32) (param $negative i32) (result eqref)
  (local $n (ref null $Ints)) (local $d (ref null $Ints))
  (local $lower (ref null $Ints)) (local $upper (ref null $Ints))
  (local $gap (ref null $Ints)) (local $scale i32) (local $q i64)
  (local $capacity i32)
  (local $even i32) (local $down i32) (local $up i32) (local $cmp i32)
  ;; In units of 2^(e-2) the significand is 4*m and each margin is 2,
  ;; except below normal powers of two where the spacing is halved.
  (local.set $capacity (call $fp.capacity (local.get $e) (i32.const 5)))
  (local.set $n (call $fp.new (i64.shl (local.get $m) (i64.const 2)) (local.get $capacity)))
  (local.set $d (call $fp.new (i64.const 1) (local.get $capacity)))
  (local.set $lower (call $fp.new (select (i64.const 1) (i64.const 2)
    (i32.and (i32.gt_s (local.get $e) (i32.const -1074))
      (i64.eq (local.get $m) (i64.const 0x10000000000000)))) (local.get $capacity)))
  (local.set $upper (call $fp.new (i64.const 2) (local.get $capacity)))
  (local.set $gap (call $fp.new (i64.const 0) (local.get $capacity)))
  (local.set $even (i64.eqz (i64.and (local.get $m) (i64.const 1))))
  ;; Upper estimate of floor(log10(value)) from its binary exponent.
  ;; 78913/2^18 approximates log10(2). Correct using the exact ratio below.
  (local.set $scale (i32.add (i32.const 1) (i32.shr_s
    (i32.mul (i32.const 78913)
      (i32.add (local.get $e) (i32.sub (i32.const 63) (i32.wrap_i64 (i64.clz (local.get $m))))))
    (i32.const 18))))
  (local.set $e (i32.sub (local.get $e) (i32.const 2)))
  (call $fp.scale (local.get $d) (i64.const 2) (i32.sub (i32.const 0) (local.get $e)))
  (call $fp.scale (local.get $d) (i64.const 10) (local.get $scale))
  (call $fp.scaleMargins (local.get $n) (local.get $lower) (local.get $upper)
    (i64.const 2) (local.get $e))
  (call $fp.scaleMargins (local.get $n) (local.get $lower) (local.get $upper)
    (i64.const 10) (i32.sub (i32.const 0) (local.get $scale)))
  (block $ready
    (loop $normalize
      (br_if $ready (i32.ge_s (call $fp.compare (local.get $n) (local.get $d)) (i32.const 0)))
      (call $fp.nextDigit (local.get $n) (local.get $lower) (local.get $upper))
      (local.set $scale (i32.sub (local.get $scale) (i32.const 1)))
      (br $normalize)))
  (block $finish
    (loop $digits
      (local.set $q (i64.mul (local.get $q) (i64.const 10)))
      (block $digit
        (loop $divide
          (br_if $digit (i32.lt_s (call $fp.compare (local.get $n) (local.get $d)) (i32.const 0)))
          (call $fp.subtract (local.get $n) (local.get $n) (local.get $d))
          (local.set $q (i64.add (local.get $q) (i64.const 1)))
          (br $divide)))
      ;; An even binary significand includes both midpoint boundaries.
      (call $fp.subtract (local.get $gap) (local.get $d) (local.get $n))
      (local.set $down (i32.lt_s (call $fp.compare (local.get $n) (local.get $lower)) (local.get $even)))
      (local.set $up (i32.lt_s (call $fp.compare (local.get $gap) (local.get $upper)) (local.get $even)))
      (br_if $finish (i32.or (local.get $down) (local.get $up)))
      (call $fp.nextDigit (local.get $n) (local.get $lower) (local.get $upper))
      (local.set $scale (i32.sub (local.get $scale) (i32.const 1)))
      (br $digits)))
  (local.set $cmp (call $fp.compare (local.get $n) (local.get $gap)))
  (if (i32.and (local.get $up) (i32.or (i32.eqz (local.get $down))
      (i32.or (i32.gt_s (local.get $cmp) (i32.const 0))
        (i32.and (i32.eqz (local.get $cmp)) (i32.wrap_i64 (local.get $q))))))
    (then
      (local.set $q (i64.add (local.get $q) (i64.const 1)))
      (loop $carry
        (if (i64.eqz (i64.rem_u (local.get $q) (i64.const 10)))
          (then
            (local.set $q (i64.div_u (local.get $q) (i64.const 10)))
            (local.set $scale (i32.add (local.get $scale) (i32.const 1)))
            (br $carry))))))
  (call $fp.render (call $formatInt (local.get $q)) (local.get $scale) (local.get $negative)))

(func $fp.scaleMargins (param $n (ref null $Ints)) (param $lo (ref null $Ints))
    (param $hi (ref null $Ints)) (param $base i64) (param $power i32)
  (call $fp.scale (local.get $n) (local.get $base) (local.get $power))
  (call $fp.scale (local.get $lo) (local.get $base) (local.get $power))
  (call $fp.scale (local.get $hi) (local.get $base) (local.get $power)))

(func $fp.nextDigit (param $n (ref null $Ints)) (param $lo (ref null $Ints)) (param $hi (ref null $Ints))
  (call $fp.multiply (local.get $n) (i64.const 10) (i64.const 0))
  (call $fp.multiply (local.get $lo) (i64.const 10) (i64.const 0))
  (call $fp.multiply (local.get $hi) (i64.const 10) (i64.const 0)))

`;

function render(r: Names) {
  return `
;; Use fixed notation for 1e-6 <= abs(value) < 1e21, scientific otherwise.
(func $fp.render (param $digits eqref) (param $scale i32) (param $negative i32) (result eqref)
  (local $n i32) (local $point i32) (local $i i32) (local $pos i32)
  (local $buffer (ref null $Bytes)) (local $exp i32) (local $suffix eqref)
  (local.set $n (call $byteLen (local.get $digits)))
  (local.set $point (i32.add (local.get $n) (local.get $scale)))
  (if (i32.or (i32.le_s (local.get $point) (i32.const -6)) (i32.gt_s (local.get $point) (i32.const 21)))
    (then
      (local.set $exp (i32.sub (local.get $point) (i32.const 1)))
      (local.set $point (i32.const 1))))
  ;; The longest fixed spelling has sign, "0.", five leading zeroes,
  ;; and seventeen digits. Scientific notation takes at most 24 bytes.
  (local.set $buffer (array.new $Bytes (i32.const 48) (i32.const 25)))
  (if (local.get $negative)
    (then
      (array.set $Bytes (local.get $buffer) (i32.const 0) (i32.const 45))
      (local.set $pos (i32.const 1))))
  ;; The buffer is prefilled with ASCII zeroes, including padding.
  (if (i32.le_s (local.get $point) (i32.const 0))
    (then (local.set $i (i32.sub (local.get $point) (i32.const 1)))))
  (loop $mantissa
    (if (i32.eq (local.get $i) (local.get $point))
      (then
        (array.set $Bytes (local.get $buffer) (local.get $pos) (i32.const 46))
        (local.set $pos (i32.add (local.get $pos) (i32.const 1)))))
    (if (i32.lt_u (local.get $i) (local.get $n))
      (then (array.set $Bytes (local.get $buffer) (local.get $pos)
        (call $byte (local.get $digits) (local.get $i)))))
    (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $mantissa (i32.or (i32.lt_s (local.get $i) (local.get $n))
      (i32.lt_s (local.get $i) (local.get $point)))))
  (if (local.get $exp)
    (then
      (array.set $Bytes (local.get $buffer) (local.get $pos) (i32.const 101))
      (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
      (if (i32.gt_s (local.get $exp) (i32.const 0))
        (then
          (array.set $Bytes (local.get $buffer) (local.get $pos) (i32.const 43))
          (local.set $pos (i32.add (local.get $pos) (i32.const 1)))))
      (local.set $suffix (call $formatInt (i64.extend_i32_s (local.get $exp))))
      (local.set $i (i32.const 0))
      (loop $exponent
        (array.set $Bytes (local.get $buffer) (local.get $pos)
          (call $byte (local.get $suffix) (local.get $i)))
        (local.set $pos (i32.add (local.get $pos) (i32.const 1)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $exponent (i32.lt_u (local.get $i) (call $byteLen (local.get $suffix)))))))
  (call $text (i32.const ${r.id("String")}) (local.get $buffer) (i32.const 0) (local.get $pos)))
`;
}
