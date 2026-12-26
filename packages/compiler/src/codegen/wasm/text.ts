import { objectFields } from "./base.js";
import { Kind, type Names } from "./contract.js";
import { utf8 } from "./text-utf8.js";

const viewOps = [
  "string_to_bytes",
  "string_to_string",
  "string_as_slice",
  "byte_buffer_as_bytes",
];
const lengthOps = ["string_byte_len", "bytes_len", "byte_buffer_len"];

/** Text, slices and binary data all use views over packed UTF-8 or opaque
 * bytes. Only a builder or concatenation can own the unused tail. Each
 * extension transfers that right to the new value, keeping every previously
 * published prefix stable, even when a program appends twice to one string. */
export function text(r: Names): string {
  return `
    ;; The host can bulk-copy this independent packed array without
    ;; acquiring a writable alias to a string or its adjacent slices.
    (func $byteSnapshot (param $x eqref) (result eqref)
      (local $buffer eqref)
      (local.set $buffer (call $bytes (call $byteLen (local.get $x))))
      (call $copyBytes (local.get $buffer) (i32.const 0)
        (local.get $x) (i32.const 0) (call $byteLen (local.get $x)))
      (local.get $buffer))

    ;; Internal callers have already checked both ranges.
    (func $copyBytes (param $dst eqref) (param $to i32) (param $src eqref) (param $from i32) (param $n i32)
      (local $v (ref $TextSpan))
      (local.set $v (call $text.span (local.get $src)))
      (array.copy $Bytes $Bytes
        (ref.cast (ref $Bytes) (local.get $dst)) (local.get $to)
        (struct.get $TextSpan $bytes (local.get $v))
        (i32.add (struct.get $TextSpan $start (local.get $v)) (local.get $from))
        (local.get $n)))

    (func $text.view (param $type i32) (param $x eqref) (param $start i32) (param $n i32) (result eqref)
      (local $v (ref $TextSpan))
      (local.set $v (call $text.span (local.get $x)))
      (call $text.new (local.get $type) (struct.get $TextSpan $bytes (local.get $v))
        (i32.add (struct.get $TextSpan $start (local.get $v)) (local.get $start))
        (local.get $n) (i32.const 0)))

    (func $text.cast (param $type i32) (param $x eqref) (result eqref)
      (call $text.view (local.get $type) (local.get $x) (i32.const 0) (call $byteLen (local.get $x))))

    (func $op.string_owned (param $s i32) (param $a eqref) (result eqref)
      (local $source eqref)
      (local.set $source (call $at (local.get $a) (i32.const 0)))
      (call $text (call $siteType (local.get $s)) (call $byteSnapshot (local.get $source))
        (i32.const 0) (call $byteLen (local.get $source))))

    ${viewOps
      .map(
        (op) => `
    (func $op.${op} (param $s i32) (param $a eqref) (result eqref)
      (call $text.cast (call $siteType (local.get $s)) (call $at (local.get $a) (i32.const 0))))`,
      )
      .join("\n")}

    ${lengthOps
      .map(
        (op) => `
    (func $op.${op} (param $s i32) (param $a eqref) (result eqref)
      (call $box.i32 (call $byteLen (call $at (local.get $a) (i32.const 0)))))`,
      )
      .join("\n")}

    (func $text.lookup (param $a eqref) (result i32)
      (call $byte (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1)))))

    (func $op.string_byte_at (param $s i32) (param $a eqref) (result eqref)
      (local $b i32)
      (local.set $b (call $text.lookup (local.get $a)))
      (if (i32.lt_s (local.get $b) (i32.const 0)) (then (return (call $none))))
      (call $some (local.get $s) (call $box.i32 (local.get $b))))

    (func $op.bytes_at (param $s i32) (param $a eqref) (result eqref)
      (call $box.i32 (call $bytes.at (local.get $s) (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1))))))

    (func $bytes.view (param $value eqref) (result (ref null $Bytes) i32 i32)
      (local $v (ref $TextSpan))
      (local.set $v (call $text.span (local.get $value)))
      (struct.get $TextSpan $bytes (local.get $v))
      (struct.get $TextSpan $start (local.get $v))
      (struct.get $TextSpan $length (local.get $v)))

    (func $bytes.at (param $s i32) (param $value eqref) (param $index i32) (result i32)
      (call $bytes.read (local.get $s) (call $bytes.view (local.get $value)) (local.get $index)))

    (func $bytes.read (param $s i32) (param $bytes (ref null $Bytes))
        (param $start i32) (param $n i32) (param $index i32) (result i32)
      (if (i32.ge_u (local.get $index) (local.get $n))
        (then (call $fail (local.get $s) (i32.const ${r.id("Bytes index out of bounds")})) unreachable))
      (array.get_u $Bytes (local.get $bytes) (i32.add (local.get $start) (local.get $index))))

    (func $op.bytes_slice (param $s i32) (param $a eqref) (result eqref)
      (call $text.sliceBytes (local.get $s) (local.get $a) (i32.const 0)))

    ${append(r)}
    ${utf8(r)}
  `;
}

function append(r: Names): string {
  return `
    ;; Only zero-based spans created here can own space after their last
    ;; byte. Literal pools, subranges and interop values have no such space.
    (func $text.extend (param $type i32) (param $v (ref $TextSpan)) (param $n i32) (result (ref $TextSpan))
      (local $bytes (ref $Bytes)) (local $used i32) (local $cap i32)
      (local.set $bytes (struct.get $TextSpan $bytes (local.get $v)))
      (if (i32.and (struct.get $TextSpan $tail (local.get $v))
            (i32.le_u (local.get $n) (array.len (local.get $bytes))))
        (then (struct.set $TextSpan $tail (local.get $v) (i32.const 0)))
        (else
          (local.set $used (struct.get $TextSpan $length (local.get $v)))
          (local.set $cap (i32.mul (local.get $used) (i32.const 2)))
          (if (i32.lt_u (local.get $cap) (i32.const 16))
            (then (local.set $cap (i32.const 16))))
          (if (i32.lt_s (local.get $cap) (local.get $n))
            (then (local.set $cap (local.get $n))))
          (local.set $bytes (array.new_default $Bytes (local.get $cap)))
          (call $copyBytes (local.get $bytes) (i32.const 0) (local.get $v) (i32.const 0) (local.get $used))))
      (call $text.new (local.get $type) (local.get $bytes) (i32.const 0) (local.get $n) (i32.const 1)))

    (func $concat (param $x eqref) (param $y eqref) (result eqref)
      (local $left i32) (local $right i32) (local $result (ref $TextSpan))
      (local.set $left (call $byteLen (local.get $x)))
      (local.set $right (call $byteLen (local.get $y)))
      (if (i32.eqz (local.get $left)) (then (return (local.get $y))))
      (if (i32.eqz (local.get $right)) (then (return (local.get $x))))
      (local.set $result (call $text.extend (i32.const ${r.id("String")}) (call $text.span (local.get $x))
        (i32.add (local.get $left) (local.get $right))))
      (call $copyBytes (struct.get $TextSpan $bytes (local.get $result)) (local.get $left)
        (local.get $y) (i32.const 0) (local.get $right))
      (local.get $result))

    (func $op.concat (param $s i32) (param $a eqref) (result eqref)
      (call $concat (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1))))

    (func $op.byte_buffer_new (param $s i32) (param $a eqref) (result eqref)
      (call $text.new (call $siteType (local.get $s)) (array.new_default $Bytes (i32.const 16))
        (i32.const 0) (i32.const 0) (i32.const 1)))

    (func $op.byte_buffer_push (param $s i32) (param $a eqref) (result eqref)
      (call $bytes.push (local.get $s) (call $at (local.get $a) (i32.const 0))
        (call $unbox.i32 (call $at (local.get $a) (i32.const 1))))
      (ref.null eq))

    (func $op.byte_buffer_extend (param $s i32) (param $a eqref) (result eqref)
      (call $bytes.extend (call $at (local.get $a) (i32.const 0)) (call $at (local.get $a) (i32.const 1)))
      (ref.null eq))

    (func $bytes.extend (param $place eqref) (param $bytes eqref)
      (local $v (ref $TextSpan)) (local $n i32) (local $count i32)
      (local.set $count (call $byteLen (local.get $bytes)))
      (if (i32.eqz (local.get $count)) (then (return)))
      (local.set $v (call $text.span (call $read (local.get $place))))
      (local.set $n (struct.get $TextSpan $length (local.get $v)))
      (local.set $v (call $bytes.resize (local.get $place) (local.get $v)
        (i32.add (local.get $n) (local.get $count))))
      (call $copyBytes (struct.get $TextSpan $bytes (local.get $v)) (local.get $n)
        (local.get $bytes) (i32.const 0) (local.get $count)))

    (func $bytes.push (param $s i32) (param $place eqref) (param $b i32)
      (local $v (ref $TextSpan)) (local $n i32)
      (if (i32.gt_u (local.get $b) (i32.const 255))
        (then (call $fail (local.get $s) (i32.const ${r.id("Byte is out of range")}))))
      (local.set $v (call $text.span (call $read (local.get $place))))
      (local.set $n (struct.get $TextSpan $length (local.get $v)))
      (local.set $v (call $bytes.resize (local.get $place) (local.get $v) (i32.add (local.get $n) (i32.const 1))))
      (array.set $Bytes (struct.get $TextSpan $bytes (local.get $v)) (local.get $n) (local.get $b)))

    (func $bytes.resize (param $place eqref) (param $v (ref $TextSpan)) (param $n i32) (result (ref $TextSpan))
      (if (i32.or (struct.get $TextSpan $shared (local.get $v))
            (i32.or (i32.eqz (struct.get $TextSpan $tail (local.get $v)))
              (i32.gt_u (local.get $n) (array.len (struct.get $TextSpan $bytes (local.get $v))))))
        (then
          (local.set $v (call $text.extend (struct.get $TextSpan $type (local.get $v))
            (local.get $v) (local.get $n)))
          (call $write (local.get $place) (local.get $v)))
        (else (struct.set $TextSpan $length (local.get $v) (local.get $n))))
      (local.get $v))
  `;
}

/** Each source literal is an immutable span over the module's byte pool.
 * Cache only the strings in the program, excluding reflection metadata.
 * A literal never owns the writable tail used by concatenation. */
export function literalPool(count: number | "relocatable"): string {
  if (!count) return "";
  return `
    (global $sourceLiterals (mut (ref null $Vec)) (ref.null $Vec))
    (func $sourceLiteral (param $token i32) (param $slot i32) (result eqref)
      (local $v eqref)
      (if (ref.is_null (global.get $sourceLiterals))
        (then (global.set $sourceLiterals (array.new_default $Vec ${count === "relocatable" ? "(call $meta.word (i32.const 8))" : `(i32.const ${count})`}))))
      (local.set $v (array.get $Vec (global.get $sourceLiterals) (local.get $slot)))
      (if (ref.is_null (local.get $v))
        (then
          (local.set $v (call $literal (local.get $token)))
          (array.set $Vec (global.get $sourceLiterals) (local.get $slot) (local.get $v))))
      (local.get $v))
  `;
}

/** Reading a diagnostic needs only the packed byte view. */
export const textAccess = `
    (type $TextSpan (sub final $Obj (struct ${objectFields}
      (field $bytes (ref $Bytes))
      (field $start i32)
      (field $length (mut i32))
      (field $tail (mut i32)))))

    (func $text.new (param $type i32) (param $bytes (ref $Bytes))
        (param $start i32) (param $n i32) (param $tail i32) (result (ref $TextSpan))
      (struct.new $TextSpan (i32.const ${Kind.Text}) (local.get $type) (i32.const 0)
        (local.get $bytes) (local.get $start) (local.get $n) (local.get $tail)))

    (func $text (param $type i32) (param $bytes eqref) (param $start i32) (param $n i32) (result eqref)
      (call $text.new (local.get $type) (ref.cast (ref $Bytes) (local.get $bytes))
        (local.get $start) (local.get $n) (i32.const 0)))

    (func $text.span (param $x eqref) (result (ref $TextSpan))
      (ref.cast (ref $TextSpan) (local.get $x)))

    (func $byteLen (param $x eqref) (result i32)
      (struct.get $TextSpan $length (call $text.span (local.get $x))))

    ;; Never expose a neighboring view's bytes. -1 cannot be a byte or a
    ;; UTF-8 continuation, so it also marks the end of a valid scalar.
    (func $byte (param $x eqref) (param $i i32) (result i32)
      (local $v (ref $TextSpan))
      (local.set $v (call $text.span (local.get $x)))
      (if (i32.ge_u (local.get $i) (struct.get $TextSpan $length (local.get $v)))
        (then (return (i32.const -1))))
      (array.get_u $Bytes (struct.get $TextSpan $bytes (local.get $v))
        (i32.add (struct.get $TextSpan $start (local.get $v)) (local.get $i))))
`;
