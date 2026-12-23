import type { Names } from "./contract.js";

export function formatScalar(r: Names): string {
  return `
  (func $fmt.scalar (param $v eqref) (param $type i32) (result eqref)
    (if (ref.is_null (local.get $v))
      (then (return (call $literal (i32.const ${r.id("void")})))))
    (if (i32.eq (local.get $type) (i32.const ${r.id("bool")}))
      (then (return (call $literal
        (select (i32.const ${r.id("true")}) (i32.const ${r.id("false")})
          (call $unbox.bool (local.get $v)))))))
    (if (i32.eq (local.get $type) (i32.const ${r.id("i32")}))
      (then (return (call $formatInt (i64.extend_i32_s (call $unbox.i32 (local.get $v)))))))
    (if (i32.eq (local.get $type) (i32.const ${r.id("i64")}))
      (then (return (call $formatInt (call $unbox.i64 (local.get $v))))))
    (if (i32.eq (local.get $type) (i32.const ${r.id("f32")}))
      (then (return (call $formatFloat (f64.promote_f32 (call $unbox.f32 (local.get $v)))))))
    (call $formatFloat (call $unbox.f64 (local.get $v))))

  ;; Unsigned division also handles the magnitude of the minimum signed i64.
  (func $formatInt (param $n i64) (result eqref)
    (local $digits (ref $Bytes)) (local $i i32) (local $negative i32)
    (local.set $digits (array.new_default $Bytes (i32.const 20)))
    (local.set $i (i32.const 20))
    (if (local.tee $negative (i64.lt_s (local.get $n) (i64.const 0)))
      (then (local.set $n (i64.sub (i64.const 0) (local.get $n)))))
    (loop $more
      (local.set $i (i32.sub (local.get $i) (i32.const 1)))
      (array.set $Bytes (local.get $digits) (local.get $i)
        (i32.add (i32.const 48) (i32.wrap_i64 (i64.rem_u (local.get $n) (i64.const 10)))))
      (local.set $n (i64.div_u (local.get $n) (i64.const 10)))
      (br_if $more (i64.ne (local.get $n) (i64.const 0))))
    (if (local.get $negative)
      (then
        (local.set $i (i32.sub (local.get $i) (i32.const 1)))
        (array.set $Bytes (local.get $digits) (local.get $i) (i32.const 45))))
    (call $text (i32.const ${r.id("String")}) (local.get $digits)
      (local.get $i) (i32.sub (i32.const 20) (local.get $i))))

  (func $quote (param $v eqref) (result eqref)
    (local $out (ref $Display))
    (local.set $out (call $fmt.new (i32.const -1)))
    (call $fmt.quote (local.get $out) (local.get $v) (i32.const -1))
    (call $fmt.finish (local.get $out)))

  ;; A nested slice has a byte limit in addition to the enclosing display's
  ;; length limit. Omit a trailing partial UTF-8 scalar in its entirety.
  (func $fmt.quote (param $out (ref $Display)) (param $v eqref) (param $limit i32)
    (local $n i32) (local $i i32) (local $b i32) (local $trim i32)
    (local.set $n (call $byteLen (local.get $v)))
    (if (local.tee $trim (i32.gt_u (local.get $n) (local.get $limit)))
      (then
        (local.set $n (local.get $limit))
        (loop $boundary
          (if (i32.eq (i32.and (call $byte (local.get $v) (local.get $n)) (i32.const 192)) (i32.const 128))
            (then (local.set $n (i32.sub (local.get $n) (i32.const 1))) (br $boundary))))))
    (call $fmt.byte (local.get $out) (i32.const 34))
    (block $end (loop $more
      (br_if $end (i32.or (call $fmt.full (local.get $out))
        (i32.ge_u (local.get $i) (local.get $n))))
      (local.set $b (call $byte (local.get $v) (local.get $i)))
      (if (i32.lt_u (local.get $b) (i32.const 32))
        (then (call $fmt.control (local.get $out) (local.get $b)))
        (else
          (if (i32.or (i32.eq (local.get $b) (i32.const 34))
                (i32.eq (local.get $b) (i32.const 92)))
            (then (call $fmt.byte (local.get $out) (i32.const 92))))
          (call $fmt.byte (local.get $out) (local.get $b))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $more)))
    (if (local.get $trim)
      (then (call $fmt.append (local.get $out) (call $literal (i32.const ${r.id("…")})))))
    (call $fmt.byte (local.get $out) (i32.const 34)))

  ;; The five short escapes have names. Remaining controls use u00XX.
  (func $fmt.control (param $out (ref $Display)) (param $b i32)
    (local $low i32)
    (call $fmt.byte (local.get $out) (i32.const 92))
    ${shortEscapes
      .map(
        ([character, code]) => `
    (if (i32.eq (local.get $b) (i32.const ${character.charCodeAt(0)}))
      (then (call $fmt.byte (local.get $out) (i32.const ${code.charCodeAt(0)})) (return)))`,
      )
      .join("")}
    (call $fmt.byte (local.get $out) (i32.const 117))
    (call $fmt.byte (local.get $out) (i32.const 48))
    (call $fmt.byte (local.get $out) (i32.const 48))
    (call $fmt.byte (local.get $out) (i32.add (i32.const 48)
      (i32.shr_u (local.get $b) (i32.const 4))))
    (local.set $low (i32.and (local.get $b) (i32.const 15)))
    (call $fmt.byte (local.get $out) (i32.add (local.get $low)
      (select (i32.const 48) (i32.const 87) (i32.lt_u (local.get $low) (i32.const 10))))))
  `;
}

const shortEscapes = [
  ["\b", "b"],
  ["\t", "t"],
  ["\n", "n"],
  ["\f", "f"],
  ["\r", "r"],
] as const;
