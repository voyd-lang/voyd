import { MAX_DATA_DEPTH } from "@voyd-lang/lib/data-plan.js";
import type { Names } from "./contract.js";
import { codecPaths } from "./codec-paths.js";

/** A failed conversion short-circuits through the current projection's
 * context. A legitimate unit result can also be null. Keeping failure
 * separate avoids collisions even when decoding DecodeError itself. */
export function codecErrors(r: Names, fields = true): string {
  const names = ["kind", "category", "path", "expected", "actual", "message"];
  return `
    (type $Codec (struct
      (field $format i32)
      (field $ignore i32)
      (field $error (mut eqref))))

    (func $codec.failed (param $c (ref $Codec)) (result i32)
      (i32.eqz (ref.is_null (struct.get $Codec $error (local.get $c)))))

    (func $codec.json (param $c (ref $Codec)) (result i32)
      (i32.eq (struct.get $Codec $format (local.get $c)) (i32.const ${r.id("json")})))

    (func $codec.msgpack (param $c (ref $Codec)) (result i32)
      (i32.eq (struct.get $Codec $format (local.get $c)) (i32.const ${r.id("msgpack")})))

    (func $codec.native (param $c (ref $Codec)) (result i32)
      (i32.eq (struct.get $Codec $format (local.get $c)) (i32.const ${r.id("data")})))

    (func $codec.failure (param $category i32) (param $path eqref) (param $expected eqref)
        (param $actual eqref) (param $cause eqref) (result eqref)
      (local $kind eqref) (local $message eqref)
      (if (ref.is_null (local.get $cause))
        (then
          (local.set $kind (call $unit (local.get $category)))
          (local.set $message
            (call $concat (call $literal (i32.const ${r.id("expected ")}))
              (call $concat (local.get $expected)
                (call $concat (call $literal (i32.const ${r.id(", got ")})) (local.get $actual))))))
        (else
          (local.set $kind
            (call $record1 (local.get $category) (i32.const ${r.id("cause")}) (local.get $cause)))
          (local.set $message (call $field (local.get $cause) (i32.const ${r.id("message")})))))
      (local.set $message
        (call $concat (call $literal (local.get $category))
          (call $concat (call $literal (i32.const ${r.id(" at ")}))
            (call $concat (local.get $path)
              (call $concat (call $literal (i32.const ${r.id(": ")})) (local.get $message))))))
      (call $record (i32.const ${r.id("DecodeError")})
        (array.new_fixed $Vec 6
          ${names.map((f) => `(call $box.i32 (i32.const ${r.id(f)}))`).join("\n          ")})
        (array.new_fixed $Vec 6
          (local.get $kind) (call $literal (local.get $category)) (local.get $path)
          (local.get $expected) (local.get $actual) (local.get $message))))

    (func $codecError (param $category i32) (param $path eqref) (param $expected eqref)
        (param $actual eqref) (result eqref)
      (call $codec.failure (local.get $category) (local.get $path)
        (local.get $expected) (local.get $actual) (ref.null eq)))

    (func $codec.problem (param $c (ref $Codec)) (param $category i32) (param $path (ref null $CodecPath))
        (param $expected eqref) (param $actual eqref) (result eqref)
      (struct.set $Codec $error (local.get $c)
        (call $codecError (local.get $category) (call $codec.path (local.get $path)) (local.get $expected) (local.get $actual)))
      (ref.null eq))

    (func $codec.limit (param $c (ref $Codec)) (param $path (ref null $CodecPath)) (param $depth i32) (result eqref)
      (struct.set $Codec $error (local.get $c) (call $codec.depthError (call $codec.path (local.get $path)) (local.get $depth)))
      (ref.null eq))

    (func $codec.depthError (param $path eqref) (param $depth i32) (result eqref)
      (call $codecError (i32.const ${r.id("LimitExceeded")}) (local.get $path)
        (call $literal (i32.const ${r.id("at most " + MAX_DATA_DEPTH + " levels of nested data")}))
        (call $formatInt (i64.extend_i32_u (local.get $depth)))))

    (func $codec.custom (param $c (ref $Codec)) (param $path (ref null $CodecPath)) (param $expected eqref)
        (param $actual eqref) (param $cause eqref) (result eqref)
      (struct.set $Codec $error (local.get $c)
        (call $codec.failure (i32.const ${r.id("CustomDtoFailure")}) (call $codec.path (local.get $path))
          (local.get $expected) (local.get $actual) (local.get $cause)))
      (ref.null eq))

    (func $codec.mismatch (param $c (ref $Codec)) (param $path (ref null $CodecPath)) (param $v eqref)
        (param $dynamic i32) (param $wire i32) (result eqref)
      (local $actual eqref)
      (if (call $codec.msgpack (local.get $c))
        (then (local.set $actual (call $codec.describe (local.get $v))))
        (else
          (local.set $wire (local.get $dynamic))
          (local.set $actual (call $literal (call $type (local.get $v))))))
      (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")}) (local.get $path)
        (call $literal (local.get $wire)) (local.get $actual)))
    ${codecPaths(r, fields)}
  `;
}
