import { Kind, type Names } from "./contract.js";

/** Shared storage primitives. References use eqref throughout the module.
 * Native operands stay unboxed until a value enters a generic aggregate or a
 * polymorphic calling convention. The tag on a box keeps bool distinct
 * from i32, and preserves the width and bit pattern of floats. */
export function base(r: Names): string {
  return `
    (type $Vec (array (mut eqref)))
    (type $Ints (array (mut i32)))
    (type $Bytes (array (mut i8)))
    (type $Obj (sub (struct ${objectFields})))
    (type $Payload (sub final $Obj (struct ${objectFields} (field $data (mut eqref)))))
    (type $Scalar (struct (field $type i32) (field $bits i64)))
    (type $Foreign (struct (field $value externref)))

    (func $obj (param $kind i32) (param $type i32) (param $data eqref) (result eqref)
      (struct.new $Payload (local.get $kind) (local.get $type) (i32.const 0) (local.get $data)))
    (func $kind (param $v eqref) (result i32)
      (if (ref.is_null (local.get $v)) (then (return (i32.const ${Kind.Void}))))
      (if (ref.test (ref $Scalar) (local.get $v)) (then (return (i32.const ${Kind.Scalar}))))
      (struct.get $Obj $kind (ref.cast (ref $Obj) (local.get $v))))
    (func $type (param $v eqref) (result i32)
      (if (ref.is_null (local.get $v)) (then (return (i32.const ${r.id("void")}))))
      (if (ref.test (ref $Scalar) (local.get $v))
        (then (return (struct.get $Scalar $type (ref.cast (ref $Scalar) (local.get $v))))))
      (struct.get $Obj $type (ref.cast (ref $Obj) (local.get $v))))
    (func $data (param $v eqref) (result eqref)
      (struct.get $Payload $data (ref.cast (ref $Payload) (local.get $v))))
    (func $setData (param $v eqref) (param $data eqref)
      (struct.set $Payload $data (ref.cast (ref $Payload) (local.get $v)) (local.get $data)))
    (func $shared (param $v eqref) (result i32)
      (struct.get $Obj $shared (ref.cast (ref $Obj) (local.get $v))))
    (func $mark (param $v eqref)
      (struct.set $Obj $shared (ref.cast (ref $Obj) (local.get $v)) (i32.const 1)))
    (func $opaque (param $id i32) (param $ref externref) (result eqref)
      (call $obj (i32.const ${Kind.Opaque}) (local.get $id) (struct.new $Foreign (local.get $ref))))
    (func $host (param $v eqref) (result externref)
      (struct.get $Foreign $value (ref.cast (ref $Foreign) (call $data (local.get $v)))))

    (func $vec (param $n i32) (result eqref) (array.new_default $Vec (local.get $n)))
    (func $at (param $v eqref) (param $i i32) (result eqref)
      (array.get $Vec (ref.cast (ref $Vec) (local.get $v)) (local.get $i)))
    (func $put (param $v eqref) (param $i i32) (param $x eqref)
      (array.set $Vec (ref.cast (ref $Vec) (local.get $v)) (local.get $i) (local.get $x)))
    (func $len (param $v eqref) (result i32)
      (array.len (ref.cast (ref $Vec) (local.get $v))))
    (func $bytes (param $n i32) (result eqref) (array.new_default $Bytes (local.get $n)))
    (func $storeByte (param $v eqref) (param $index i32) (param $x i32)
      (array.set $Bytes (ref.cast (ref $Bytes) (local.get $v)) (local.get $index) (local.get $x)))
    ${scalarAccessors(r)}
    ${metrics(r)}
  `;
}

// Every concrete subtype repeats this prefix so generic kind, type and
// snapshot operations still use the same header without an outer wrapper.
export const objectFields = `
  (field $kind i32) (field $type i32)
  (field $shared (mut i32))`;

function scalarAccessors(r: Names) {
  const bits =
    "(struct.get $Scalar $bits (ref.cast (ref $Scalar) (local.get $v)))";
  const forms = [
    [
      "bool",
      "i32",
      "(i64.extend_i32_u (local.get $v))",
      `(i32.wrap_i64 ${bits})`,
    ],
    [
      "i32",
      "i32",
      "(i64.extend_i32_s (local.get $v))",
      `(i32.wrap_i64 ${bits})`,
    ],
    ["i64", "i64", "(local.get $v)", bits],
    [
      "f32",
      "f32",
      "(i64.extend_i32_u (i32.reinterpret_f32 (local.get $v)))",
      `(f32.reinterpret_i32 (i32.wrap_i64 ${bits}))`,
    ],
    [
      "f64",
      "f64",
      "(i64.reinterpret_f64 (local.get $v))",
      `(f64.reinterpret_i64 ${bits})`,
    ],
  ];
  return forms
    .map(
      ([id, type, pack, unpack]) => `
    (func $box.${id} (param $v ${type}) (result eqref)
      (struct.new $Scalar (i32.const ${r.id(id!)}) ${pack}))
    (func $unbox.${id} (param $v eqref) (result ${type}) ${unpack})
  `,
    )
    .join("");
}

function metrics(r: Names) {
  if (!r.instrument) return "(func $enter) (func $leave)";
  return `
    (global $live (mut i32) (i32.const 0))
    (global $paused (mut i32) (i32.const 0))
    (global $peak (mut i32) (i32.const 0))
    (func $enter
      (global.set $live (i32.add (global.get $live) (i32.const 1)))
      (if (i32.gt_u (global.get $live) (global.get $peak))
        (then (global.set $peak (global.get $live)))))
    (func $leave
      (if (i32.eqz (global.get $live)) (then unreachable))
      (global.set $live (i32.sub (global.get $live) (i32.const 1))))
    (func (export "$metric.peakLiveFrames") (result i32) (global.get $peak))
    (func (export "$metric.liveFrames") (result i32) (global.get $live))
  `;
}
