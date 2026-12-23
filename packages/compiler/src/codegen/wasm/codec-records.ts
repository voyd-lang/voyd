import type { Field, Plan, RecordPlan } from "@voyd-lang/lib/data-plan.js";
import type { Projection } from "./codec.js";
import type { Names } from "./contract.js";

/** A variant uses the same projection as an ordinary nominal record. Only
 * the tag changes, except when a custom or reserved-field payload must live
 * under a separate 'value' property. Those wrappers are in the shared plan. */
export function unionBody(
  graph: Projection,
  plan: Extract<Plan, { kind: "union" }>,
): string {
  const { r, decode } = graph;
  const cases = plan.variants.map(({ tag, payload, wrapped }) => {
    const match = decode
      ? `(call $codec.equalName (local.get $value) (i32.const ${r.id(tag)}))`
      : `(i32.eq (local.get $i) (i32.const ${r.id(payload.id)}))`;
    return `
    (if ${match}
      (then (return_call ${graph.target(payload, wrapped)} (local.get $c) (local.get $v)
        (local.get $p) (local.get $depth) (i32.const ${r.id(tag)}))))`;
  });
  const tags = plan.variants.map(({ tag }) => tag).join(" | ");
  // Keep a missing or non-string discriminator separate from a legal
  // alternative literally named 'object' or 'undefined'.
  const select = decode
    ? `
    (local.set $value (call $codec.unique (local.get $c) (local.get $p) (local.get $v) (i32.const 1)))
    (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
    (if (i32.eq (call $type (local.get $value)) (i32.const ${r.id("String")}))
      (then ${cases.join("\n")})
      (else (local.set $value (call $codec.invalidTag (local.get $c) (local.get $value)))))
  `
    : `
    (local.set $i (call $canonical (call $type (local.get $v))))
    ${cases.join("\n")}
    (local.set $value (call $literal (local.get $i)))
  `;
  return `
    ${select}
    (call $codec.problem (local.get $c) (i32.const ${r.id("InvalidVariant")}) (local.get $p)
      (call $literal (i32.const ${r.id(tags)})) (local.get $value))
  `;
}

export function recordBody(
  graph: Projection,
  plan: RecordPlan,
  wrapped: boolean,
): string {
  const { r } = graph;
  if (!graph.decode)
    return `
    (local.set $out (call $codec.begin (local.get $c) (local.get $tag)))
    (local.set $path (struct.new $CodecPath (local.get $p) (ref.null eq) (i32.const 0)))
    ${plan.fields.map((field) => writeField(graph, field, wrapped)).join("")}
    (call $codec.finish (local.get $c) (local.get $tag) (call $read (local.get $out)))
  `;
  // A vector of nulls represents missing fields. Wire null itself is a
  // DataNull record and is always validated as a present value.
  const keys = plan.fields.map(
    ({ name }, index) =>
      `(call $put (local.get $out) (i32.const ${index}) (call $box.i32 (i32.const ${r.id(name)})))`,
  );
  const result = wrapped
    ? "(call $at (local.get $items) (i32.const 0))"
    : `(call $record (i32.const ${r.id(plan.id)}) (local.get $out) (local.get $items))`;
  return `
    (local.set $out (call $vec (i32.const ${keys.length})))
    ${keys.join("\n    ")}
    (local.set $items (call $codec.fields (local.get $c) (local.get $p) (local.get $v)
      (local.get $tag) (local.get $out) (i32.const ${r.id(plan.name)})))
    (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
    (local.set $path (struct.new $CodecPath (local.get $p) (ref.null eq) (i32.const 0)))
    ${plan.fields.map((field, i) => readField(graph, field, i)).join("")}
    ${result}
  `;
}

function writeField(graph: Projection, field: Field, wrapped: boolean) {
  const { r } = graph;
  const name = r.id(field.name);
  const source = wrapped
    ? "(local.get $v)"
    : `(call $field (local.get $v) (i32.const ${name}))`;
  const optional = field.optional
    ? `
    (br_if $omit (i32.eq (call $type (local.get $value)) (i32.const ${r.id("None")})))
    (local.set $value (call $field (local.get $value) (i32.const ${r.id("value")})))
  `
    : "";
  return `
  (block $omit
    (local.set $value ${source})
    ${optional}
    (struct.set $CodecPath $key (local.get $path) (call $literal (i32.const ${name})))
    (local.set $value (call ${graph.target(field.type)} (local.get $c) (local.get $value)
      (local.get $path) (i32.add (local.get $depth) (i32.const 1)) (i32.const 0)))
    (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
    (call $codec.append (local.get $out) (i32.const ${name}) (local.get $value)))
  `;
}

function readField(graph: Projection, field: Field, i: number) {
  const { r } = graph;
  const missing = field.optional
    ? "(local.set $value (call $none))"
    : `(return (call $codec.problem (local.get $c) (i32.const ${r.id("MissingField")}) (local.get $path)
        (call $literal (i32.const ${r.id(field.type.name)})) (call $literal (i32.const ${r.id("absent")}))))`;
  const wrap = field.optional
    ? `(local.set $value (call $record1 (i32.const ${r.id("Some<" + field.type.id + ">")})
        (i32.const ${r.id("value")}) (local.get $value)))`
    : "";
  return `
    (local.set $value (call $at (local.get $items) (i32.const ${i})))
    (struct.set $CodecPath $key (local.get $path) (call $literal (i32.const ${r.id(field.name)})))
    (if (ref.is_null (local.get $value))
      (then ${missing})
      (else
        (local.set $value (call ${graph.target(field.type)} (local.get $c) (local.get $value)
          (local.get $path) (i32.add (local.get $depth) (i32.const 1)) (i32.const 0)))
        (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
        ${wrap}))
    (call $put (local.get $items) (i32.const ${i}) (local.get $value))
  `;
}

export function codecRecords(r: Names): string {
  return `
    (func $codec.equalName (param $name eqref) (param $token i32) (result i32)
      (call $equals (i32.const ${r.id("String")}) (local.get $name)
        (call $literal (local.get $token)) (i32.const 0)))

    (func $codec.append (param $out eqref) (param $name i32) (param $v eqref)
      (call $push (local.get $out)
        (call $record (i32.const ${r.id("DataField")})
          (array.new_fixed $Vec 2 (call $box.i32 (i32.const ${r.id("name")}))
            (call $box.i32 (i32.const ${r.id("value")})))
          (array.new_fixed $Vec 2 (call $literal (local.get $name)) (local.get $v)))))

    (func $codec.begin (param $c (ref $Codec)) (param $tag i32) (result eqref)
      (local $out eqref)
      (local.set $out (call $cell
        (call $array (i32.const ${r.id("Array<DataField>")}) (call $vec (i32.const 0)))))
      (if (i32.and (i32.ne (local.get $tag) (i32.const 0)) (i32.eqz (call $codec.native (local.get $c))))
        (then (call $codec.append (local.get $out) (i32.const ${r.id("$variant")})
          (call $record1 (i32.const ${r.id("DataString")}) (i32.const ${r.id("value")})
            (call $literal (local.get $tag))))))
      (local.get $out))

    (func $codec.finish (param $c (ref $Codec)) (param $tag i32) (param $fields eqref) (result eqref)
      (if (i32.and (i32.ne (local.get $tag) (i32.const 0)) (call $codec.native (local.get $c)))
        (then (return (call $record (i32.const ${r.id("DataVariant")})
          (array.new_fixed $Vec 2 (call $box.i32 (i32.const ${r.id("name")}))
            (call $box.i32 (i32.const ${r.id("fields")})))
          (array.new_fixed $Vec 2 (call $literal (local.get $tag)) (local.get $fields))))))
      (call $record1 (i32.const ${r.id("DataObject")}) (i32.const ${r.id("fields")}) (local.get $fields)))

    ${fieldChecks(r)}
    ${fieldSlots(r)}
  `;
}

/** A union must validate all names before choosing a variant. In particular,
 * ignoring unknown fields must never allow a duplicate discriminator. */
function fieldChecks(r: Names) {
  return `
    (func $codec.unique (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref)
        (param $union i32) (result eqref)
      (local $seen eqref) (local $fields eqref) (local $field eqref)
      (local $name eqref) (local $tag eqref) (local $i i32) (local $variant i32)
      (local.set $variant (i32.and (local.get $union) (call $codec.native (local.get $c))))
      (if (i32.ne (call $type (local.get $v))
            (select (i32.const ${r.id("DataVariant")}) (i32.const ${r.id("DataObject")})
              (local.get $variant)))
        (then (return (call $codec.mismatch (local.get $c) (local.get $p) (local.get $v)
          (select (i32.const ${r.id("DataVariant")}) (i32.const ${r.id("DataObject")}) (local.get $union))
          (i32.const ${r.id("record")})))))
      (local.set $fields (call $field (local.get $v) (i32.const ${r.id("fields")})))
      ;; MessagePack already validates every key while parsing the map.
      (if (i32.and (i32.eqz (call $codec.msgpack (local.get $c)))
            (i32.or (local.get $variant) (i32.gt_u (call $size (local.get $fields)) (i32.const 1))))
        (then (local.set $seen (call $stringSet))))
      (if (i32.and (i32.eqz (local.get $union)) (ref.is_null (local.get $seen)))
        (then (return (ref.null eq))))
      (if (local.get $variant) (then
        (drop (call $stringSetInsert (local.get $seen) (call $literal (i32.const ${r.id("$variant")}))))
        (local.set $tag (call $field (local.get $v) (i32.const ${r.id("name")})))))
      (block $done (loop $scan
        (br_if $done (i32.ge_u (local.get $i) (call $size (local.get $fields))))
        (local.set $field (call $item (local.get $fields) (local.get $i)))
        (local.set $name (call $field (local.get $field) (i32.const ${r.id("name")})))
        (if (i32.eqz (ref.is_null (local.get $seen))) (then
          (if (i32.eqz (call $stringSetInsert (local.get $seen) (local.get $name)))
            (then (return (call $codec.problem (local.get $c) (i32.const ${r.id("DuplicateField")})
              (struct.new $CodecPath (local.get $p) (local.get $name) (i32.const 0))
              (call $literal (i32.const ${r.id("a unique field")})) (local.get $name)))))))
        (if (local.get $union) (then
          (if (call $codec.equalName (local.get $name) (i32.const ${r.id("$variant")})) (then
            (local.set $tag (call $field (local.get $field) (i32.const ${r.id("value")})))
            (if (i32.eq (call $type (local.get $tag)) (i32.const ${r.id("DataString")}))
              (then (local.set $tag (call $field (local.get $tag) (i32.const ${r.id("value")})))))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $scan)))
      (local.get $tag))

    (func $codec.invalidTag (param $c (ref $Codec)) (param $v eqref) (result eqref)
      (local $type i32)
      (if (ref.is_null (local.get $v)) (then (return (call $literal (i32.const ${r.id("undefined")})))))
      (local.set $type (call $type (local.get $v)))
      (if (i32.eq (local.get $type) (i32.const ${r.id("DataBool")}))
        (then (return (call $literal (i32.const ${r.id("boolean")})))))
      ${["DataI32", "DataF32", "DataF64"]
        .map(
          (key) => `
      (if (i32.eq (local.get $type) (i32.const ${r.id(key)}))
        (then (return (call $literal (i32.const ${r.id("number")})))))`,
        )
        .join("")}
      (if (i32.or (i32.eq (local.get $type) (i32.const ${r.id("DataI64")}))
                  (i32.eq (local.get $type) (i32.const ${r.id("DataU64")})))
        (then (return (call $literal
          (select (i32.const ${r.id("bigint")}) (i32.const ${r.id("number")}) (call $codec.msgpack (local.get $c)))))))
      (call $literal (i32.const ${r.id("object")})))
  `;
}

function fieldSlots(r: Names) {
  return `
    (func $codec.index (param $keys eqref) (param $name eqref) (result i32)
      (local $i i32)
      (block $end (loop $find
        (br_if $end (i32.ge_u (local.get $i) (call $len (local.get $keys))))
        (if (call $codec.equalName (local.get $name)
              (call $unbox.i32 (call $at (local.get $keys) (local.get $i))))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $find)))
      (i32.const -1))

    (func $codec.fields (param $c (ref $Codec)) (param $p (ref null $CodecPath)) (param $v eqref)
        (param $tag i32) (param $keys eqref) (param $type i32) (result eqref)
      (local $fields eqref) (local $name eqref) (local $out eqref)
      (local $field eqref) (local $i i32) (local $slot i32)
      (if (i32.eqz (local.get $tag)) (then
        (drop (call $codec.unique (local.get $c) (local.get $p) (local.get $v) (i32.const 0)))
        (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))))
      (local.set $fields (call $field (local.get $v) (i32.const ${r.id("fields")})))
      (local.set $out (call $vec (call $len (local.get $keys))))
      (block $done (loop $scan
        (br_if $done (i32.ge_u (local.get $i) (call $size (local.get $fields))))
        (local.set $field (call $item (local.get $fields) (local.get $i)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $name (call $field (local.get $field) (i32.const ${r.id("name")})))
        (if (local.get $tag)
          (then (br_if $scan (call $codec.equalName (local.get $name) (i32.const ${r.id("$variant")})))))
        (local.set $slot (call $codec.index (local.get $keys) (local.get $name)))
        (if (i32.lt_s (local.get $slot) (i32.const 0)) (then
          (br_if $scan (struct.get $Codec $ignore (local.get $c)))
          (return (call $codec.problem (local.get $c) (i32.const ${r.id("UnknownField")})
            (struct.new $CodecPath (local.get $p) (local.get $name) (i32.const 0))
            (call $concat (call $literal (i32.const ${r.id("a declared field of ")}))
              (call $literal (local.get $type)))
            (local.get $name)))))
        (call $put (local.get $out) (local.get $slot)
          (call $field (local.get $field) (i32.const ${r.id("value")})))
        (br $scan)))
      (local.get $out))
  `;
}
