/**
 * Unsigned arithmetic shared by decimal input and output. Word zero is the
 * number of occupied words. Words 1..n are little-endian base 2^32 digits.
 * Parsing long inputs reserves 128 words. The largest input denominator
 * is 10^1123, and normalization and division take at most two more bits.
 */
export const floatLimbs: string = `
;; For short inputs and output, size scratch buffers to the exponent. Each
;; binary exponent step needs one bit, each decimal step at most four. Four
;; extra words cover the <= 60-bit coefficient, scaling, carry and rounding
;; to word boundaries. The fifth is the length.
(func $fp.capacity (param $e i32) (param $shift i32) (result i32)
  (if (i32.lt_s (local.get $e) (i32.const 0))
    (then (local.set $e (i32.sub (i32.const 0) (local.get $e)))))
  (i32.add (i32.const 5) (i32.shr_u (local.get $e) (local.get $shift))))

(func $fp.new (param $value i64) (param $capacity i32) (result (ref null $Ints))
  (local $a (ref null $Ints))
  (local.set $a (array.new_default $Ints (local.get $capacity)))
  (array.set $Ints (local.get $a) (i32.const 0)
    (i32.add (i32.const 1) (i64.gt_u (local.get $value) (i64.const 0xffffffff))))
  (array.set $Ints (local.get $a) (i32.const 1) (i32.wrap_i64 (local.get $value)))
  (array.set $Ints (local.get $a) (i32.const 2)
    (i32.wrap_i64 (i64.shr_u (local.get $value) (i64.const 32))))
  (local.get $a))

(func $fp.bits (param $a (ref null $Ints)) (result i32)
  (local $n i32)
  (local.set $n (array.get $Ints (local.get $a) (i32.const 0)))
  (i32.sub (i32.shl (local.get $n) (i32.const 5))
    (i32.clz (array.get $Ints (local.get $a) (local.get $n)))))

;; a = a * factor + carry. Multiplication never needs more than 64 bits.
(func $fp.multiply (param $a (ref null $Ints)) (param $factor i64) (param $carry i64)
  (local $n i32) (local $i i32)
  (local.set $n (array.get $Ints (local.get $a) (i32.const 0)))
  (local.set $i (i32.const 1))
  (loop $digits
    (local.set $carry (i64.add (local.get $carry)
      (i64.mul (local.get $factor)
        (i64.extend_i32_u (array.get $Ints (local.get $a) (local.get $i))))))
    (array.set $Ints (local.get $a) (local.get $i) (i32.wrap_i64 (local.get $carry)))
    (local.set $carry (i64.shr_u (local.get $carry) (i64.const 32)))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $digits (i32.le_u (local.get $i) (local.get $n))))
  (if (i64.ne (local.get $carry) (i64.const 0))
    (then
      (array.set $Ints (local.get $a) (local.get $i) (i32.wrap_i64 (local.get $carry)))
      (array.set $Ints (local.get $a) (i32.const 0) (local.get $i)))))

;; Multiply by 2^exponent or 10^exponent in full-word chunks.
(func $fp.scale (param $a (ref null $Ints)) (param $base i64) (param $exponent i32)
  (local $step i32) (local $chunk i64) (local $factor i64)
  (if (i64.eq (local.get $base) (i64.const 2))
    (then (local.set $step (i32.const 31)) (local.set $chunk (i64.const 2147483648)))
    (else (local.set $step (i32.const 9)) (local.set $chunk (i64.const 1000000000))))
  (block $short
    (loop $chunks
      (br_if $short (i32.lt_s (local.get $exponent) (local.get $step)))
      (call $fp.multiply (local.get $a) (local.get $chunk) (i64.const 0))
      (local.set $exponent (i32.sub (local.get $exponent) (local.get $step)))
      (br $chunks)))
  (if (i32.gt_s (local.get $exponent) (i32.const 0))
    (then
      (local.set $factor (i64.const 1))
      (loop $rest
        (local.set $factor (i64.mul (local.get $factor) (local.get $base)))
        (local.set $exponent (i32.sub (local.get $exponent) (i32.const 1)))
        (br_if $rest (local.get $exponent)))
      (call $fp.multiply (local.get $a) (local.get $factor) (i64.const 0)))))

;; Compare lengths first, then words from most significant to least significant.
(func $fp.compare (param $a (ref null $Ints)) (param $b (ref null $Ints)) (result i32)
  (local $i i32) (local $x i32) (local $y i32)
  (local.set $i (array.get $Ints (local.get $a) (i32.const 0)))
  (local.set $y (array.get $Ints (local.get $b) (i32.const 0)))
  (if (i32.ne (local.get $i) (local.get $y))
    (then (return (i32.sub (local.get $i) (local.get $y)))))
  (loop $words
    (local.set $x (array.get $Ints (local.get $a) (local.get $i)))
    (local.set $y (array.get $Ints (local.get $b) (local.get $i)))
    (if (i32.ne (local.get $x) (local.get $y))
      (then (return (select (i32.const 1) (i32.const -1)
        (i32.gt_u (local.get $x) (local.get $y))))))
    (local.set $i (i32.sub (local.get $i) (i32.const 1)))
    (br_if $words (local.get $i)))
  (i32.const 0))

;; out = a - b, with a >= b. The destination may alias a.
(func $fp.subtract (param $out (ref null $Ints))
    (param $a (ref null $Ints)) (param $b (ref null $Ints))
  (local $i i32) (local $n i32) (local $m i32) (local $size i32) (local $word i64)
  (local.set $n (array.get $Ints (local.get $a) (i32.const 0)))
  (local.set $m (array.get $Ints (local.get $b) (i32.const 0)))
  (local.set $size (i32.const 1))
  (local.set $i (i32.const 1))
  (loop $words
    (local.set $word (i64.add (i64.shr_s (local.get $word) (i64.const 32))
      (i64.extend_i32_u (array.get $Ints (local.get $a) (local.get $i)))))
    (if (i32.le_u (local.get $i) (local.get $m))
      (then (local.set $word (i64.sub (local.get $word)
        (i64.extend_i32_u (array.get $Ints (local.get $b) (local.get $i)))))))
    (array.set $Ints (local.get $out) (local.get $i) (i32.wrap_i64 (local.get $word)))
    (if (i32.wrap_i64 (local.get $word)) (then (local.set $size (local.get $i))))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $words (i32.le_u (local.get $i) (local.get $n))))
  (array.set $Ints (local.get $out) (i32.const 0) (local.get $size)))
`;
