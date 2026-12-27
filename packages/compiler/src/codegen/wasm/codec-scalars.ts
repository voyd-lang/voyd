import type { Scalar } from "@voyd-lang/lib/data-plan.js";
import type { Projection } from "./codec.js";
import type { Names } from "./contract.js";

const tags: Record<Exclude<Scalar, "u32" | "u64">, string> = {
  void: "DataNull",
  bool: "DataBool",
  i32: "DataI32",
  i64: "DataI64",
  f32: "DataF32",
  f64: "DataF64",
  String: "DataString",
  Bytes: "DataBytes",
};

export function scalarBody(graph: Projection, scalar: Scalar): string {
  if (scalar === "u32" || scalar === "u64")
    throw new Error("Unsigned codecs require the Voyd compiler");
  const { r } = graph;
  const tag = r.id(tags[scalar]);
  const value = r.id("value");
  if (graph.decode) {
    const exact =
      scalar === "void"
        ? "(ref.null eq)"
        : `(call $field (local.get $v) (i32.const ${value}))`;
    return `
      (if (i32.eq (call $type (local.get $v)) (i32.const ${tag}))
        (then (return ${exact})))
      (call $codec.coerce (local.get $c) (local.get $p) (local.get $v)
        (i32.const ${tag}) (i32.const ${r.id(scalar)}))
    `;
  }
  if (scalar === "void") return `(call $unit (i32.const ${tag}))`;
  const wrap = `(call $record1 (i32.const ${tag}) (i32.const ${value}) (local.get $v))`;
  // The JSON writer in std owns Base64 emission for DataBytes.
  if (scalar === "i64")
    return `
      (if (call $codec.json (local.get $c))
        (then (return (call $record1 (i32.const ${r.id("DataString")}) (i32.const ${value})
          (call $formatInt (call $unbox.i64 (local.get $v)))))))
      ${wrap}
    `;
  if (scalar !== "f32" && scalar !== "f64") return wrap;
  const n =
    scalar === "f32"
      ? "(f64.promote_f32 (call $unbox.f32 (local.get $v)))"
      : "(call $unbox.f64 (local.get $v))";
  return `
    (if (call $codec.json (local.get $c))
      (then (if (i32.eqz (f64.lt (f64.abs ${n}) (f64.const inf)))
        (then (return (call $codec.nonfinite (local.get $c) (local.get $p) ${n}))))))
    ${wrap}
  `;
}

/** DataValue requires exact scalar tags. JSON distinguishes integer tokens
 * from decimal tokens. MessagePack additionally accepts integral floating
 * values in a signed integer's range, as on the SDK boundary. */
export function codecScalars(r: Names, json: boolean): string {
  return `
    (func $codec.coerce (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref)
        (param $tag i32) (param $want i32) (result eqref)
      (local $got i32) (local $value eqref) (local $n f64) (local $wide i64)
      (local.set $got (call $type (local.get $v)))
      (block $mismatch
        (br_if $mismatch (call $codec.native (local.get $c)))
        ${json ? jsonConversions(r) : ""}
        (if (i32.eq (local.get $got) (i32.const ${r.id("DataI32")}))
          (then
            (local.set $wide (i64.extend_i32_s (call $unbox.i32
              (call $field (local.get $v) (i32.const ${r.id("value")})))))
            (if (i32.eq (local.get $want) (i32.const ${r.id("i64")}))
              (then (return (call $box.i64 (local.get $wide)))))
            (return (call $codec.float (local.get $c) (local.get $p) (local.get $v)
              (local.get $tag) (local.get $want) (f64.convert_i64_s (local.get $wide))))))
        (if (i32.eq (local.get $got) (i32.const ${r.id("DataF32")}))
          (then (local.set $n (f64.promote_f32 (call $unbox.f32
            (call $field (local.get $v) (i32.const ${r.id("value")}))))))
          (else
            (br_if $mismatch (i32.ne (local.get $got) (i32.const ${r.id("DataF64")})))
            (local.set $n (call $unbox.f64 (call $field (local.get $v) (i32.const ${r.id("value")}))))))
        (if (call $codec.msgpack (local.get $c))
          (then
            (if (f64.eq (f64.trunc (local.get $n)) (local.get $n)) (then
              (if (i32.and (i32.eq (local.get $want) (i32.const ${r.id("i32")}))
                    (i32.and (f64.ge (local.get $n) (f64.const -2147483648))
                      (f64.lt (local.get $n) (f64.const 2147483648))))
                (then (return (call $box.i32 (i32.trunc_f64_s (local.get $n))))))
              (if (i32.and (i32.eq (local.get $want) (i32.const ${r.id("i64")}))
                    (f64.le (f64.abs (local.get $n)) (f64.const 9007199254740991)))
                (then (return (call $box.i64 (i64.trunc_f64_s (local.get $n))))))))))
        (return (call $codec.float (local.get $c) (local.get $p) (local.get $v)
          (local.get $tag) (local.get $want) (local.get $n))))
      (call $codec.mismatch (local.get $c) (local.get $p) (local.get $v)
        (local.get $tag) (local.get $want)))

    (func $codec.float (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref)
        (param $tag i32) (param $want i32) (param $n f64) (result eqref)
      (if (i32.eq (local.get $want) (i32.const ${r.id("f64")}))
        (then (return (call $box.f64 (local.get $n)))))
      (if (i32.eq (local.get $want) (i32.const ${r.id("f32")}))
        (then
          (if (i32.and (call $codec.json (local.get $c))
                (i32.eqz (f32.lt (f32.abs (f32.demote_f64 (local.get $n))) (f32.const inf))))
            (then (return (call $codec.nonfinite (local.get $c) (local.get $p) (local.get $n)))))
          (return (call $box.f32 (f32.demote_f64 (local.get $n))))))
      (call $codec.mismatch (local.get $c) (local.get $p) (local.get $v)
        (local.get $tag) (local.get $want)))

    (func $codec.nonfinite (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $n f64) (result eqref)
      (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")}) (local.get $p)
        (call $literal (i32.const ${r.id("a finite JSON number")})) (call $formatFloat (local.get $n))))

    ${describe(r)}
  `;
}

function jsonConversions(r: Names): string {
  return `
    (if (call $codec.json (local.get $c)) (then
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataString")})) (then
        (local.set $value (call $field (local.get $v) (i32.const ${r.id("value")})))
        (if (i32.eq (local.get $want) (i32.const ${r.id("i64")}))
          (then (return (call $codec.integer (local.get $c) (local.get $p) (local.get $value)))))
        (if (i32.eq (local.get $want) (i32.const ${r.id("Bytes")}))
          (then (return (call $codec.base64 (local.get $c) (local.get $p) (local.get $value)))))))
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataI64")})) (then
        (br_if $mismatch (i32.and
          (i32.ne (local.get $want) (i32.const ${r.id("f32")}))
          (i32.ne (local.get $want) (i32.const ${r.id("f64")}))))
        (local.set $wide (call $unbox.i64 (call $field (local.get $v) (i32.const ${r.id("value")}))))
        (if (i64.gt_u (i64.add (local.get $wide) (i64.const 9007199254740991)) (i64.const 18014398509481982))
          (then (return (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")})
            (local.get $p) (call $literal (i32.const ${r.id("a safe integer")})) (call $formatInt (local.get $wide))))))
        (return (call $codec.float (local.get $c) (local.get $p) (local.get $v)
          (local.get $tag) (local.get $want) (f64.convert_i64_s (local.get $wide))))))))
  `;
}

function describe(r: Names): string {
  const value = `(call $field (local.get $v) (i32.const ${r.id("value")}))`;
  const spellings: Record<string, string> = {
    DataNull: "null",
    DataBool: "boolean",
    DataString: "string",
    DataArray: "array",
    DataBytes: "Bytes",
  };
  return `
    (func $codec.describe (param $v eqref) (result eqref)
      (local $got i32) (local $n i64)
      (local.set $got (call $type (local.get $v)))
      ${Object.entries(spellings)
        .map(
          ([type, name]) => `
      (if (i32.eq (local.get $got) (i32.const ${r.id(type)}))
        (then (return (call $literal (i32.const ${r.id(name)})))))`,
        )
        .join("")}
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataI32")}))
        (then (return (call $formatInt (i64.extend_i32_s (call $unbox.i32 ${value}))))))
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataI64")}))
        (then (return (call $formatInt (call $unbox.i64 ${value})))))
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataU64")}))
        (then
          (local.set $n (call $unbox.i64 ${value}))
          (return (call $concat
            (call $formatInt (i64.div_u (local.get $n) (i64.const 10)))
            (call $formatInt (i64.rem_u (local.get $n) (i64.const 10)))))))
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataF32")}))
        (then (return (call $formatFloat (f64.promote_f32 (call $unbox.f32 ${value}))))))
      (if (i32.eq (local.get $got) (i32.const ${r.id("DataF64")}))
        (then (return (call $formatFloat (call $unbox.f64 ${value})))))
      (call $literal (i32.const ${r.id("object")})))
  `;
}
