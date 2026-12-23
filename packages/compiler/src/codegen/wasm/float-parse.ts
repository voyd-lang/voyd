/**
 * The JSON reader has already checked the lexical grammar. Keep 800
 * significant digits and a sticky bit. Every rounding boundary has the
 * form m * 2^e with m < 2^54 and e >= -1075, so its exact decimal expansion
 * needs at most 768 significant digits (2^54 * 5^1075). Only an
 * exact tie can depend on whether a later input digit was nonzero.
 */
export const decimalReader: string = `
(func $op.string_parse_f64 (param $s i32) (param $a eqref) (result eqref)
  (local $text eqref) (local $len i32) (local $i i32) (local $c i32)
  (local $negative i32) (local $fraction i32) (local $digits i32)
  (local $prefix i64) (local $number (ref null $Ints)) (local $sticky i32)
  (local $power i64) (local $magnitude i64) (local $value f64)
  (local.set $text (call $at (local.get $a) (i32.const 0)))
  (local.set $len (call $byteLen (local.get $text)))
  (local.set $negative (i32.eq (call $byte (local.get $text) (i32.const 0)) (i32.const 45)))
  (local.set $i (local.get $negative))
  (block $end
    (loop $scan
      (br_if $end (i32.ge_u (local.get $i) (local.get $len)))
      (local.set $c (call $byte (local.get $text) (local.get $i)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (if (i32.eq (local.get $c) (i32.const 46))
        (then (local.set $fraction (i32.const 1)) (br $scan)))
      (if (i32.eq (i32.or (local.get $c) (i32.const 32)) (i32.const 101))
        (then
          (local.set $power (i64.add (local.get $power)
            (call $fp.exponent (local.get $text) (local.get $i) (local.get $len))))
          (br $end)))
      (local.set $c (i32.sub (local.get $c) (i32.const 48)))
      (local.set $power (i64.sub (local.get $power) (i64.extend_i32_u (local.get $fraction))))
      (br_if $scan (i32.eqz (i32.or (local.get $digits) (local.get $c))))
      (if (i32.eq (local.get $digits) (i32.const 800))
        (then
          (local.set $sticky (i32.or (local.get $sticky) (local.get $c)))
          (local.set $power (i64.add (local.get $power) (i64.const 1)))
          (br $scan)))
      (local.set $digits (i32.add (local.get $digits) (i32.const 1)))
      (if (i32.le_u (local.get $digits) (i32.const 18))
        (then
          (local.set $prefix (i64.add (i64.mul (local.get $prefix) (i64.const 10))
            (i64.extend_i32_u (local.get $c)))))
        (else
          (if (ref.is_null (local.get $number))
            (then (local.set $number (call $fp.new (local.get $prefix) (i32.const 129)))))
          (call $fp.multiply (local.get $number) (i64.const 10) (i64.extend_i32_u (local.get $c)))))
      (br $scan)))
  ;; magnitude counts positions left of the decimal point, ignoring
  ;; leading zeros. Values below 1e-324 underflow even after rounding.
  (local.set $magnitude (i64.add (local.get $power) (i64.extend_i32_u (local.get $digits))))
  (block $done
    (br_if $done (i32.eqz (local.get $digits)))
    (br_if $done (i64.lt_s (local.get $magnitude) (i64.const -323)))
    (if (i64.gt_s (local.get $magnitude) (i64.const 309)) (then (return (call $none))))
    ;; Both operands in this range are exact f64 values. One hardware
    ;; multiplication or division rounds directly to the nearest binary64.
    (if (i32.and (i32.le_u (local.get $digits) (i32.const 15))
        (i64.le_u (i64.add (local.get $power) (i64.const 22)) (i64.const 44)))
      (then
        (local.set $value (call $fp.small (f64.convert_i64_u (local.get $prefix))
          (i32.wrap_i64 (local.get $power))))
        (br $done)))
    (if (ref.is_null (local.get $number))
      (then (local.set $number (call $fp.new (local.get $prefix)
        (call $fp.capacity (i32.wrap_i64 (local.get $power)) (i32.const 3))))))
    (local.set $value (call $fp.binary (local.get $number)
      (i32.wrap_i64 (local.get $power)) (local.get $sticky)))
    (if (f64.eq (local.get $value) (f64.const inf)) (then (return (call $none)))))
  (call $some (local.get $s) (call $box.f64
    (select (f64.neg (local.get $value)) (local.get $value) (local.get $negative)))))

;; Saturate outside the range any mantissa length could compensate for.
(func $fp.exponent (param $text eqref) (param $i i32) (param $len i32) (result i64)
  (local $first i32) (local $n i64)
  (local.set $first (call $byte (local.get $text) (local.get $i)))
  (if (i32.or (i32.eq (local.get $first) (i32.const 45)) (i32.eq (local.get $first) (i32.const 43)))
    (then (local.set $i (i32.add (local.get $i) (i32.const 1)))))
  (loop $digits
    (local.set $n (i64.add (i64.mul (local.get $n) (i64.const 10))
      (i64.extend_i32_u (i32.sub (call $byte (local.get $text) (local.get $i)) (i32.const 48)))))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $digits (i32.and (i32.lt_u (local.get $i) (local.get $len))
      (i64.lt_u (local.get $n) (i64.const 4294967296)))))
  (select (i64.sub (i64.const 0) (local.get $n)) (local.get $n)
    (i32.eq (local.get $first) (i32.const 45))))

(func $fp.small (param $n f64) (param $power i32) (result f64)
  (local $factor f64) (local $i i32)
  (if (i32.eqz (local.get $power)) (then (return (local.get $n))))
  (local.set $factor (f64.const 1))
  (local.set $i (select (local.get $power) (i32.sub (i32.const 0) (local.get $power))
    (i32.gt_s (local.get $power) (i32.const 0))))
  (loop $scale
    (local.set $factor (f64.mul (local.get $factor) (f64.const 10)))
    (local.set $i (i32.sub (local.get $i) (i32.const 1)))
    (br_if $scale (local.get $i)))
  (if (result f64) (i32.gt_s (local.get $power) (i32.const 0))
    (then (f64.mul (local.get $n) (local.get $factor)))
    (else (f64.div (local.get $n) (local.get $factor)))))

;; Normalize n * 10^power to (n/d) * 2^e with 1 <= n/d < 2. Each step of
;; long division takes one significant bit, leaving twice the remainder.
(func $fp.binary (param $n (ref null $Ints)) (param $power i32) (param $sticky i32) (result f64)
  (local $d (ref null $Ints)) (local $e i32) (local $p i32) (local $q i64) (local $cmp i32)
  (local.set $d (call $fp.new (i64.const 1) (array.len (local.get $n))))
  (call $fp.scale (local.get $n) (i64.const 10) (local.get $power))
  (call $fp.scale (local.get $d) (i64.const 10) (i32.sub (i32.const 0) (local.get $power)))
  (local.set $e (i32.sub (call $fp.bits (local.get $n)) (call $fp.bits (local.get $d))))
  (call $fp.scale (local.get $d) (i64.const 2) (local.get $e))
  (call $fp.scale (local.get $n) (i64.const 2) (i32.sub (i32.const 0) (local.get $e)))
  (if (i32.lt_s (call $fp.compare (local.get $n) (local.get $d)) (i32.const 0))
    (then
      (call $fp.multiply (local.get $n) (i64.const 2) (i64.const 0))
      (local.set $e (i32.sub (local.get $e) (i32.const 1)))))
  (if (i32.gt_s (local.get $e) (i32.const 1023)) (then (return (f64.const inf))))
  (if (i32.lt_s (local.get $e) (i32.const -1075)) (then (return (f64.const 0))))
  ;; Subnormals have fewer than 53 significant bits. A value exactly
  ;; halfway between zero and the least subnormal takes zero bits here.
  (local.set $p (select (i32.const 53) (i32.add (local.get $e) (i32.const 1075))
    (i32.ge_s (local.get $e) (i32.const -1022))))
  (block $round
    (loop $bits
      (br_if $round (i32.eqz (local.get $p)))
      (local.set $q (i64.shl (local.get $q) (i64.const 1)))
      (if (i32.ge_s (call $fp.compare (local.get $n) (local.get $d)) (i32.const 0))
        (then
          (call $fp.subtract (local.get $n) (local.get $n) (local.get $d))
          (local.set $q (i64.add (local.get $q) (i64.const 1)))))
      (call $fp.multiply (local.get $n) (i64.const 2) (i64.const 0))
      (local.set $p (i32.sub (local.get $p) (i32.const 1)))
      (br $bits)))
  (local.set $cmp (call $fp.compare (local.get $n) (local.get $d)))
  (if (i32.or (i32.gt_s (local.get $cmp) (i32.const 0))
      (i32.and (i32.eqz (local.get $cmp)) (i32.or (i32.ne (local.get $sticky) (i32.const 0))
        (i32.and (i32.wrap_i64 (local.get $q)) (i32.const 1)))))
    (then (local.set $q (i64.add (local.get $q) (i64.const 1)))))
  ;; The leading significand bit contributes one to the biased exponent.
  ;; Any carry from rounding can propagate into the next binade.
  (if (i32.ge_s (local.get $e) (i32.const -1022))
    (then (local.set $q (i64.add (local.get $q)
      (i64.shl (i64.extend_i32_u (i32.add (local.get $e) (i32.const 1022))) (i64.const 52))))))
  (f64.reinterpret_i64 (local.get $q)))
`;
