import { MAX_DATA_DEPTH } from "@voyd-lang/lib/data-plan.js";
import type { Names } from "./contract.js";

export function reader(r: Names): string {
  return `
    (type $MpReader (struct (field $source eqref) (field $pos (mut i32))))

    (func $mpDecode (param $bytes eqref) (result eqref)
      (local $reader (ref null $MpReader)) (local $value eqref)
      (local.set $reader (struct.new $MpReader (local.get $bytes) (i32.const 0)))
      (local.set $value (call $mp.read (local.get $reader) (ref.null $CodecPath) (i32.const 0)))
      (if (call $mp.failed (local.get $value)) (then (return (local.get $value))))
      (if (call $mp.remaining (local.get $reader))
        (then (return_call $mp.invalid (call $literal (i32.const ${r.id("$")})) (i32.const ${r.id("trailing bytes")}))))
      (local.get $value))

    (func $mp.failed (param $value eqref) (result i32)
      (i32.eq (call $type (local.get $value)) (i32.const ${r.id("DecodeError")})))

    (func $mp.scalar (param $type i32) (param $value eqref) (result eqref)
      (call $record1 (local.get $type) (i32.const ${r.id("value")}) (local.get $value)))

    (func $mp.i32 (param $n i32) (result eqref)
      (call $mp.scalar (i32.const ${r.id("DataI32")}) (call $box.i32 (local.get $n))))

    (func $mp.truncated (param $path (ref null $CodecPath)) (result eqref)
      (call $mp.invalid (call $codec.path (local.get $path)) (i32.const ${r.id("truncated input")})))

    ${readValue(r)}
    ${readNumber(r)}
    ${readBlob(r)}
    ${readSequence(r)}
    ${input}
  `;
}

function readValue(r: Names): string {
  return `
    (func $mp.read (param $reader (ref null $MpReader)) (param $path (ref null $CodecPath))
        (param $depth i32) (result eqref)
      (local $tag i32) (local $width i32) (local $bits i64)
      (if (i32.gt_u (local.get $depth) (i32.const ${MAX_DATA_DEPTH}))
        (then (return_call $codec.depthError (call $codec.path (local.get $path)) (local.get $depth))))
      (if (i32.eqz (call $mp.remaining (local.get $reader)))
        (then (return_call $mp.truncated (local.get $path))))
      (local.set $tag (call $mp.octet (local.get $reader)))
      (if (i32.lt_u (local.get $tag) (i32.const 0x80))
        (then (return_call $mp.i32 (local.get $tag))))
      (if (i32.ge_u (local.get $tag) (i32.const 0xe0))
        (then (return_call $mp.i32 (i32.extend8_s (local.get $tag)))))
      (if (i32.lt_u (local.get $tag) (i32.const 0xa0))
        (then (return_call $mp.readSequence (local.get $reader) (local.get $path) (local.get $depth)
          (i32.and (local.get $tag) (i32.const 15)) (i32.lt_u (local.get $tag) (i32.const 0x90)))))
      (if (i32.lt_u (local.get $tag) (i32.const 0xc0))
        (then (return_call $mp.readBlob (local.get $reader) (local.get $path)
          (i32.and (local.get $tag) (i32.const 31)) (i32.const 1))))
      (if (i32.eq (local.get $tag) (i32.const 0xc0))
        (then (return_call $unit (i32.const ${r.id("DataNull")}))))
      (if (i32.eq (i32.and (local.get $tag) (i32.const 0xfe)) (i32.const 0xc2))
        (then (return_call $mp.scalar (i32.const ${r.id("DataBool")})
          (call $box.bool (i32.and (local.get $tag) (i32.const 1))))))

      ;; The remaining tags prefix a big-endian number or length.
      (local.set $width (call $mp.width (local.get $tag)))
      (if (i32.eqz (local.get $width))
        (then (return_call $mp.unsupported (local.get $path) (local.get $tag))))
      (if (i32.gt_u (local.get $width) (call $mp.remaining (local.get $reader)))
        (then (return_call $mp.truncated (local.get $path))))
      (loop $octets
        (local.set $bits (i64.or (i64.shl (local.get $bits) (i64.const 8))
          (i64.extend_i32_u (call $mp.octet (local.get $reader)))))
        (br_if $octets (local.tee $width (i32.sub (local.get $width) (i32.const 1)))))
      (if (i32.ge_u (local.get $tag) (i32.const 0xdc))
        (then (return_call $mp.readSequence (local.get $reader) (local.get $path) (local.get $depth)
          (i32.wrap_i64 (local.get $bits)) (i32.ge_u (local.get $tag) (i32.const 0xde)))))
      (if (i32.or (i32.ge_u (local.get $tag) (i32.const 0xd9))
                  (i32.le_u (local.get $tag) (i32.const 0xc6)))
        (then (return_call $mp.readBlob (local.get $reader) (local.get $path)
          (i32.wrap_i64 (local.get $bits)) (i32.ge_u (local.get $tag) (i32.const 0xd9)))))
      (call $mp.readNumber (local.get $tag) (local.get $bits)))

    (func $mp.unsupported (param $path (ref null $CodecPath)) (param $tag i32) (result eqref)
      (local $hex eqref)
      (local.set $hex (call $literal (i32.const ${r.id("0123456789abcdef")})))
      (call $codecError (i32.const ${r.id("InvalidEncoding")}) (call $codec.path (local.get $path))
        (call $literal (i32.const ${r.id("one MessagePack value")}))
        (call $concat
          (call $concat (call $literal (i32.const ${r.id("unsupported tag 0x")}))
            (call $text.view (i32.const ${r.id("String")}) (local.get $hex)
              (i32.shr_u (local.get $tag) (i32.const 4)) (i32.const 1)))
          (call $text.view (i32.const ${r.id("String")}) (local.get $hex)
            (i32.and (local.get $tag) (i32.const 15)) (i32.const 1)))))
  `;
}

// Retain all bits of uint64 on input. Its upper half has no matching Voyd
// signed scalar. The typed conversion reports the range mismatch at its path.
function readNumber(r: Names): string {
  return `
    (func $mp.readNumber (param $tag i32) (param $bits i64) (result eqref)
      (local $n i32)
      (local.set $n (i32.wrap_i64 (local.get $bits)))
      (if (i32.eq (local.get $tag) (i32.const 0xca))
        (then (return_call $mp.scalar (i32.const ${r.id("DataF32")})
          (call $box.f32 (f32.reinterpret_i32 (local.get $n))))))
      (if (i32.eq (local.get $tag) (i32.const 0xcb))
        (then (return_call $mp.scalar (i32.const ${r.id("DataF64")})
          (call $box.f64 (f64.reinterpret_i64 (local.get $bits))))))
      (if (i32.or (i32.eq (local.get $tag) (i32.const 0xcf))
                  (i32.eq (local.get $tag) (i32.const 0xd3)))
        (then (return_call $mp.scalar
          (select (i32.const ${r.id("DataU64")}) (i32.const ${r.id("DataI64")})
            (i32.and (i32.eq (local.get $tag) (i32.const 0xcf))
                     (i64.lt_s (local.get $bits) (i64.const 0))))
          (call $box.i64 (local.get $bits)))))
      (if (i32.and (i32.eq (local.get $tag) (i32.const 0xce)) (i32.lt_s (local.get $n) (i32.const 0)))
        (then (return_call $mp.scalar (i32.const ${r.id("DataF64")})
          (call $box.f64 (f64.convert_i32_u (local.get $n))))))
      (if (i32.eq (local.get $tag) (i32.const 0xd0))
        (then (return_call $mp.i32 (i32.extend8_s (local.get $n)))))
      (if (i32.eq (local.get $tag) (i32.const 0xd1))
        (then (return_call $mp.i32 (i32.extend16_s (local.get $n)))))
      (call $mp.i32 (local.get $n)))
  `;
}

function readBlob(r: Names): string {
  return `
    (func $mp.readBlob (param $reader (ref null $MpReader)) (param $path (ref null $CodecPath))
        (param $n i32) (param $string i32) (result eqref)
      (local $p i32) (local $value eqref)
      (if (i32.gt_u (local.get $n) (call $mp.remaining (local.get $reader)))
        (then (return_call $mp.truncated (local.get $path))))
      (local.set $p (struct.get $MpReader $pos (local.get $reader)))
      (struct.set $MpReader $pos (local.get $reader) (i32.add (local.get $p) (local.get $n)))
      (local.set $value (call $text.view
        (select (i32.const ${r.id("String")}) (i32.const ${r.id("Bytes")}) (local.get $string))
        (struct.get $MpReader $source (local.get $reader)) (local.get $p) (local.get $n)))
      (if (i32.eqz (local.get $string))
        (then (return_call $mp.scalar (i32.const ${r.id("DataBytes")}) (local.get $value))))
      (if (i32.eqz (call $utf8.valid (local.get $value)))
        (then (return_call $mp.invalid (call $codec.path (local.get $path)) (i32.const ${r.id("invalid UTF-8")}))))
      (call $mp.scalar (i32.const ${r.id("DataString")}) (local.get $value)))
  `;
}

// An untrusted 32-bit length is only a loop bound. Grow collections one
// successfully decoded item at a time. Check map keys before reading their
// values, even for fields that the requested schema will eventually ignore.
function readSequence(r: Names): string {
  return `
    (func $mp.readSequence (param $reader (ref null $MpReader)) (param $path (ref null $CodecPath))
        (param $depth i32) (param $n i32) (param $map i32) (result eqref)
      (local $i i32) (local $items eqref) (local $seen eqref) (local $key eqref)
      (local $at (ref null $CodecPath)) (local $child eqref)
      (local.set $at (struct.new $CodecPath (local.get $path) (ref.null eq) (i32.const 0)))
      (local.set $items (call $cell (call $array
        (select (i32.const ${r.id("Array<DataField>")}) (i32.const ${r.id("Array<DataValue>")})
          (local.get $map)) (call $vec (i32.const 0)))))
      (local.set $depth (i32.add (local.get $depth) (i32.const 1)))
      (if (i32.and (local.get $map) (i32.gt_u (local.get $n) (i32.const 1)))
        (then (local.set $seen (call $stringSet))))
      (block $done (loop $each
        (br_if $done (i32.eq (local.get $i) (local.get $n)))
        (if (local.get $map)
          (then
            (local.set $key (call $mp.read (local.get $reader) (local.get $path) (local.get $depth)))
            (if (call $mp.failed (local.get $key)) (then (return (local.get $key))))
            (if (i32.ne (call $type (local.get $key)) (i32.const ${r.id("DataString")}))
              (then (return_call $mp.invalid (call $codec.path (local.get $path)) (i32.const ${r.id("map key must be a string")}))))
            (local.set $key (call $field (local.get $key) (i32.const ${r.id("value")})))
            (struct.set $CodecPath $key (local.get $at) (local.get $key))
            (if (i32.eqz (ref.is_null (local.get $seen)))
              (then
                (if (i32.eqz (call $stringSetInsert (local.get $seen) (local.get $key)))
                  (then (return_call $codecError (i32.const ${r.id("DuplicateField")}) (call $codec.path (local.get $at))
                    (call $literal (i32.const ${r.id("a unique field")})) (local.get $key)))))))
          (else (struct.set $CodecPath $index (local.get $at) (local.get $i))))
        (local.set $child (call $mp.read (local.get $reader) (local.get $at) (local.get $depth)))
        (if (call $mp.failed (local.get $child)) (then (return (local.get $child))))
        (if (local.get $map)
          (then (local.set $child (call $record (i32.const ${r.id("DataField")})
            (array.new_fixed $Vec 2
              (call $box.i32 (i32.const ${r.id("name")}))
              (call $box.i32 (i32.const ${r.id("value")})))
            (array.new_fixed $Vec 2 (local.get $key) (local.get $child))))))
        (call $push (local.get $items) (local.get $child))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $each)))
      (call $record1
        (select (i32.const ${r.id("DataObject")}) (i32.const ${r.id("DataArray")}) (local.get $map))
        (select (i32.const ${r.id("fields")}) (i32.const ${r.id("values")}) (local.get $map))
        (call $read (local.get $items))))
  `;
}

const input = `
  (func $mp.remaining (param $reader (ref null $MpReader)) (result i32)
    (i32.sub (call $byteLen (struct.get $MpReader $source (local.get $reader)))
      (struct.get $MpReader $pos (local.get $reader))))

  (func $mp.octet (param $reader (ref null $MpReader)) (result i32)
    (local $p i32)
    (local.set $p (struct.get $MpReader $pos (local.get $reader)))
    (struct.set $MpReader $pos (local.get $reader) (i32.add (local.get $p) (i32.const 1)))
    (call $byte (struct.get $MpReader $source (local.get $reader)) (local.get $p)))

  ;; Number payload or length prefix width in bytes, zero for unsupported tags.
  (func $mp.width (param $tag i32) (result i32)
    (if (i32.ge_u (local.get $tag) (i32.const 0xdc))
      (then (return (i32.shl (i32.const 2) (i32.and (local.get $tag) (i32.const 1))))))
    (if (i32.ge_u (local.get $tag) (i32.const 0xd9))
      (then (return (i32.shl (i32.const 1) (i32.sub (local.get $tag) (i32.const 0xd9))))))
    (if (i32.ge_u (local.get $tag) (i32.const 0xd4)) (then (return (i32.const 0))))
    (if (i32.ge_u (local.get $tag) (i32.const 0xcc))
      (then (return (i32.shl (i32.const 1) (i32.and (local.get $tag) (i32.const 3))))))
    (if (i32.ge_u (local.get $tag) (i32.const 0xca))
      (then (return (i32.shl (i32.const 4) (i32.and (local.get $tag) (i32.const 1))))))
    (if (i32.le_u (i32.sub (local.get $tag) (i32.const 0xc4)) (i32.const 2))
      (then (return (i32.shl (i32.const 1) (i32.sub (local.get $tag) (i32.const 0xc4))))))
    (i32.const 0))
`;
