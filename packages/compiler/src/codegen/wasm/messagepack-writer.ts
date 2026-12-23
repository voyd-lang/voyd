import { MAX_DATA_DEPTH } from "@voyd-lang/lib/data-plan.js";
import type { Names } from "./contract.js";

export function writer(r: Names): string {
  return `
    (type $MpWriter (struct
      (field $bytes (mut (ref $Bytes)))
      (field $pos (mut i32))
      (field $error (mut eqref))))

    (func $mpEncode (param $input eqref) (result eqref)
      (local $w (ref null $MpWriter))
      (local.set $w (struct.new $MpWriter
        (array.new_default $Bytes (i32.const 256)) (i32.const 0) (ref.null eq)))
      (call $mp.write (local.get $w) (local.get $input) (i32.const 0))
      (if (ref.is_null (struct.get $MpWriter $error (local.get $w)))
        (then (return (call $text (i32.const ${r.id("Bytes")})
          (struct.get $MpWriter $bytes (local.get $w)) (i32.const 0)
          (struct.get $MpWriter $pos (local.get $w))))))
      (struct.get $MpWriter $error (local.get $w)))

    ${writeValue(r)}
    ${writeSequence(r)}
    ${writeNumbers}
    ${writeHeader}
    ${output(r)}
  `;
}

function writeValue(r: Names): string {
  return `
    (func $mp.write (param $w (ref null $MpWriter)) (param $node eqref) (param $depth i32)
      (local $type i32) (local $value eqref) (local $n i64)
      (if (i32.gt_u (local.get $depth) (i32.const ${MAX_DATA_DEPTH}))
        (then
          (struct.set $MpWriter $error (local.get $w)
            (call $codec.depthError (call $literal (i32.const ${r.id("$")})) (local.get $depth)))
          (return)))
      (local.set $type (call $type (local.get $node)))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataNull")}))
        (then (return_call $mp.tag (local.get $w) (i32.const 0xc0))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataArray")}))
        (then (return_call $mp.sequence (local.get $w)
          (call $field (local.get $node) (i32.const ${r.id("values")}))
          (local.get $depth) (i32.const 0))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataObject")}))
        (then (return_call $mp.sequence (local.get $w)
          (call $field (local.get $node) (i32.const ${r.id("fields")}))
          (local.get $depth) (i32.const 1))))

      (local.set $value (call $field (local.get $node) (i32.const ${r.id("value")})))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataBool")}))
        (then (return_call $mp.tag (local.get $w)
          (i32.add (i32.const 0xc2) (call $unbox.bool (local.get $value))))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataI32")}))
        (then (return_call $mp.integer (local.get $w)
          (i64.extend_i32_s (call $unbox.i32 (local.get $value))))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataI64")}))
        (then
          (local.set $n (call $unbox.i64 (local.get $value)))
          (return_call $mp.number (local.get $w)
            (select (i32.const 0xd3) (i32.const 0xcf) (i64.lt_s (local.get $n) (i64.const 0)))
            (i32.const 8) (local.get $n))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataF32")}))
        (then (return_call $mp.float (local.get $w)
          (f64.promote_f32 (call $unbox.f32 (local.get $value))))))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataF64")}))
        (then (return_call $mp.float (local.get $w) (call $unbox.f64 (local.get $value)))))
      (call $mp.blob (local.get $w) (local.get $value)
        (i32.eq (local.get $type) (i32.const ${r.id("DataString")}))))
  `;
}

function writeSequence(r: Names): string {
  return `
    (func $mp.sequence (param $w (ref null $MpWriter)) (param $items eqref)
        (param $depth i32) (param $map i32)
      (local $n i32) (local $i i32) (local $child eqref)
      (local.set $n (call $size (local.get $items)))
      (call $mp.header (local.get $w) (local.get $n)
        (select (i32.const 0x80) (i32.const 0x90) (local.get $map))
        (i32.const 16) (i32.const 0)
        (select (i32.const 0xde) (i32.const 0xdc) (local.get $map)))
      (loop $each
        (if (i32.eq (local.get $i) (local.get $n)) (then (return)))
        (if (i32.eqz (ref.is_null (struct.get $MpWriter $error (local.get $w))))
          (then (return)))
        (local.set $child (call $item (local.get $items) (local.get $i)))
        (if (local.get $map) (then
          (call $mp.blob (local.get $w)
            (call $field (local.get $child) (i32.const ${r.id("name")})) (i32.const 1))
          (local.set $child (call $field (local.get $child) (i32.const ${r.id("value")})))))
        (call $mp.write (local.get $w) (local.get $child)
          (i32.add (local.get $depth) (i32.const 1)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $each)))
  `;
}

// Preserve the narrow encodings used for ordinary numbers. A negative zero
// must bypass the integer path even though it compares equal to positive zero.
const writeNumbers = `
  (func $mp.float (param $w (ref null $MpWriter)) (param $x f64)
    (if (i32.and
          (i32.and (f64.ge (local.get $x) (f64.const -2147483648))
                   (f64.lt (local.get $x) (f64.const 4294967296)))
          (i32.and (f64.eq (f64.trunc (local.get $x)) (local.get $x))
                   (i64.ne (i64.reinterpret_f64 (local.get $x)) (i64.const 0x8000000000000000))))
      (then (return_call $mp.integer (local.get $w) (i64.trunc_f64_s (local.get $x)))))
    (call $mp.number (local.get $w) (i32.const 0xcb) (i32.const 8)
      (i64.reinterpret_f64 (local.get $x))))

  (func $mp.integer (param $w (ref null $MpWriter)) (param $n i64)
    (if (i64.lt_s (local.get $n) (i64.const 0))
      (then
        (if (i64.ge_s (local.get $n) (i64.const -32))
          (then (return_call $mp.tag (local.get $w) (i32.wrap_i64 (local.get $n)))))
        (if (i64.ge_s (local.get $n) (i64.const -128))
          (then (return_call $mp.number (local.get $w) (i32.const 0xd0) (i32.const 1) (local.get $n))))
        (if (i64.ge_s (local.get $n) (i64.const -32768))
          (then (return_call $mp.number (local.get $w) (i32.const 0xd1) (i32.const 2) (local.get $n))))
        (return_call $mp.number (local.get $w) (i32.const 0xd2) (i32.const 4) (local.get $n))))
    (call $mp.header (local.get $w) (i32.wrap_i64 (local.get $n))
      (i32.const 0) (i32.const 128) (i32.const 0xcc) (i32.const 0xcd)))
`;

// Fixed, 8-bit, 16-bit and 32-bit headers for positive integers and lengths.
// A zero fixed limit or 8-bit tag means that format has no such header.
const writeHeader = `
  (func $mp.header (param $w (ref null $MpWriter)) (param $n i32)
      (param $prefix i32) (param $limit i32) (param $tag8 i32) (param $tag16 i32)
    (local $bits i64)
    (if (i32.lt_u (local.get $n) (local.get $limit))
      (then (return_call $mp.tag (local.get $w) (i32.add (local.get $prefix) (local.get $n)))))
    (local.set $bits (i64.extend_i32_u (local.get $n)))
    (if (i32.and (i32.ne (local.get $tag8) (i32.const 0)) (i32.lt_u (local.get $n) (i32.const 256)))
      (then (return_call $mp.number (local.get $w) (local.get $tag8) (i32.const 1) (local.get $bits))))
    (if (i32.lt_u (local.get $n) (i32.const 65536))
      (then (return_call $mp.number (local.get $w) (local.get $tag16) (i32.const 2) (local.get $bits))))
    (call $mp.number (local.get $w) (i32.add (local.get $tag16) (i32.const 1))
      (i32.const 4) (local.get $bits)))

  (func $mp.blob (param $w (ref null $MpWriter)) (param $value eqref) (param $string i32)
    (local $n i32) (local $p i32)
    (local.set $n (call $byteLen (local.get $value)))
    (if (local.get $string)
      (then (call $mp.header (local.get $w) (local.get $n)
        (i32.const 0xa0) (i32.const 32) (i32.const 0xd9) (i32.const 0xda)))
      (else (call $mp.header (local.get $w) (local.get $n)
        (i32.const 0) (i32.const 0) (i32.const 0xc4) (i32.const 0xc5))))
    (local.set $p (call $mp.reserve (local.get $w) (local.get $n)))
    (if (i32.ge_s (local.get $p) (i32.const 0))
      (then (call $copyBytes (struct.get $MpWriter $bytes (local.get $w)) (local.get $p)
        (local.get $value) (i32.const 0) (local.get $n)))))
`;

function output(r: Names): string {
  return `
    (func $mp.reserve (param $w (ref null $MpWriter)) (param $n i32) (result i32)
      (local $old (ref null $Bytes)) (local $new (ref null $Bytes))
      (local $p i32) (local $end i32) (local $cap i32)
      (if (i32.eqz (ref.is_null (struct.get $MpWriter $error (local.get $w))))
        (then (return (i32.const -1))))
      (local.set $p (struct.get $MpWriter $pos (local.get $w)))
      (local.set $end (i32.add (local.get $p) (local.get $n)))
      (if (i32.lt_s (local.get $end) (i32.const 0))
        (then
          (struct.set $MpWriter $error (local.get $w)
            (call $mp.invalid (call $literal (i32.const ${r.id("$")}))
              (i32.const ${r.id("message too large")})))
          (return (i32.const -1))))
      (local.set $old (struct.get $MpWriter $bytes (local.get $w)))
      (local.set $cap (array.len (local.get $old)))
      (if (i32.gt_u (local.get $end) (local.get $cap))
        (then
          (local.set $cap (i32.mul (local.get $cap) (i32.const 2)))
          (local.set $new (array.new_default $Bytes
            (select (local.get $end) (local.get $cap) (i32.gt_s (local.get $end) (local.get $cap)))))
          (array.copy $Bytes $Bytes (local.get $new) (i32.const 0)
            (local.get $old) (i32.const 0) (local.get $p))
          (struct.set $MpWriter $bytes (local.get $w) (ref.as_non_null (local.get $new)))))
      (struct.set $MpWriter $pos (local.get $w) (local.get $end))
      (local.get $p))

    (func $mp.tag (param $w (ref null $MpWriter)) (param $tag i32)
      (local $p i32)
      (local.set $p (call $mp.reserve (local.get $w) (i32.const 1)))
      (if (i32.ge_s (local.get $p) (i32.const 0))
        (then (array.set $Bytes (struct.get $MpWriter $bytes (local.get $w))
          (local.get $p) (local.get $tag)))))

    ;; Fill the payload from right to left so the least significant byte is last.
    (func $mp.number (param $w (ref null $MpWriter)) (param $tag i32)
        (param $width i32) (param $bits i64)
      (local $p i32) (local $dst (ref null $Bytes))
      (local.set $p (call $mp.reserve (local.get $w) (i32.add (local.get $width) (i32.const 1))))
      (if (i32.lt_s (local.get $p) (i32.const 0)) (then (return)))
      (local.set $dst (struct.get $MpWriter $bytes (local.get $w)))
      (array.set $Bytes (local.get $dst) (local.get $p) (local.get $tag))
      (loop $octet
        (array.set $Bytes (local.get $dst) (i32.add (local.get $p) (local.get $width))
          (i32.wrap_i64 (local.get $bits)))
        (local.set $bits (i64.shr_u (local.get $bits) (i64.const 8)))
        (br_if $octet (local.tee $width (i32.sub (local.get $width) (i32.const 1))))))
  `;
}
