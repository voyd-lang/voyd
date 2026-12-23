import { Kind, type Names } from "./contract.js";
import { formatBuffer } from "./format-buffer.js";
import { formatScalar } from "./format-scalar.js";

/** The static type controls visible fields. Only a union selects its concrete
 * alternative at runtime. Keep closures, references and other handles opaque. */
export function format(r: Names): string {
  return [
    formatBuffer(r),
    formatScalar(r),
    interpolation(r),
    fields(r),
    sequences(r),
  ].join("\n");
}

const maxDepth = 6;
const maxItems = 32;
const maxLength = 4096;

function interpolation(r: Names): string {
  return `
  ;; Reuse ordinary concatenation so a loop extending a string can retain
  ;; its capacity. Only compound values need a bounded display buffer.
  (func $op.text (param $s i32) (param $a eqref) (result eqref)
    (local $i i32) (local $n i32) (local $result eqref)
    (local.set $n (call $len (local.get $a)))
    (if (i32.eqz (local.get $n)) (then (return (call $literal (i32.const 0)))))
    (local.set $result (call $fmt.part (local.get $s) (local.get $a) (i32.const 0)))
    (loop $more
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (if (i32.ge_u (local.get $i) (local.get $n)) (then (return (local.get $result))))
      (local.set $result (call $concat (local.get $result)
        (call $fmt.part (local.get $s) (local.get $a) (local.get $i))))
      (br $more)))

  (func $fmt.part (param $s i32) (param $a eqref) (param $i i32) (result eqref)
    (local $out (ref $Display)) (local $t i32) (local $v eqref) (local $actual i32)
    (local.set $v (call $at (local.get $a) (local.get $i)))
    (local.set $actual (call $type (local.get $v)))
    (if (i32.eq (local.get $actual) (i32.const ${r.id("String")}))
      (then (return (local.get $v))))
    (if (i32.eq (local.get $actual) (i32.const ${r.id("StringSlice")}))
      (then (return (call $text.cast (i32.const ${r.id("String")}) (local.get $v)))))
    (if (call $fmt.isScalar (local.get $v))
      (then (return (call $fmt.scalar (local.get $v) (local.get $actual)))))
    (local.set $t (call $siteArg (local.get $s) (local.get $i)))
    (if (i32.eqz (local.get $t))
      (then (local.set $t (call $siteInput (local.get $s) (local.get $i)))))
    (local.set $out (call $fmt.new (i32.const ${maxLength})))
    (call $fmt.write (local.get $out) (local.get $v) (local.get $t) (i32.const 0))
    (call $fmt.finish (local.get $out)))

  (func $fmt.isScalar (param $v eqref) (result i32)
    (i32.or (ref.is_null (local.get $v))
      (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Scalar}))))

  (func $fmt.write (param $out (ref $Display)) (param $v eqref)
                   (param $t i32) (param $depth i32)
    (local $actual i32) (local $kind i32) (local $name i32)
    (local.set $actual (call $type (local.get $v)))
    (if (call $fmt.isScalar (local.get $v))
      (then
        (call $fmt.append (local.get $out) (call $fmt.scalar (local.get $v) (local.get $actual)))
        (return)))
    (if (i32.eq (local.get $actual) (i32.const ${r.id("String")}))
      (then
        (call $fmt.quote (local.get $out) (local.get $v) (i32.const -1))
        (return)))
    (if (i32.eq (local.get $depth) (i32.const ${maxDepth}))
      (then ${append(r, "…")} (return)))
    (if (i32.eq (local.get $actual) (i32.const ${r.id("StringSlice")}))
      (then
        (call $fmt.quote (local.get $out) (local.get $v) (i32.const ${maxLength}))
        (return)))
    (if (i32.eq (call $typeKind (local.get $t)) (i32.const ${r.id("union")}))
      (then (local.set $t (local.get $actual))))
    (local.set $kind (call $typeKind (local.get $t)))
    (local.set $name (call $typeName (local.get $t)))
    (if (i32.eqz (local.get $name)) (then ${append(r, "<value>")} (return)))
    (if (i32.eq (local.get $kind) (i32.const ${r.id("fn")}))
      (then ${append(r, "<function>")} (return)))
    (local.set $depth (i32.add (local.get $depth) (i32.const 1)))
    (if (i32.or (i32.eq (local.get $kind) (i32.const ${r.id("object")}))
                (i32.eq (local.get $kind) (i32.const ${r.id("record")})))
      (then
        (if (i32.eq (local.get $kind) (i32.const ${r.id("object")}))
          (then
            (call $fmt.append (local.get $out) (call $literal (local.get $name)))
            ${append(r, " ")}))
        (call $fmt.fields (local.get $out) (local.get $v) (local.get $t) (local.get $depth))
        (return)))
    (if (i32.or (i32.eq (local.get $kind) (i32.const ${r.id("tuple")}))
          (i32.and (i32.eq (local.get $kind) (i32.const ${r.id("builtin")}))
            (i32.or (i32.eq (local.get $name) (i32.const ${r.id("Array")}))
              (i32.or (i32.eq (local.get $name) (i32.const ${r.id("FixedArray")}))
                      (i32.eq (local.get $name) (i32.const ${r.id("Bytes")}))))))
      (then
        (call $fmt.sequence (local.get $out) (local.get $v) (local.get $t) (local.get $depth))
        (return)))
    ${append(r, "<")}
    (call $fmt.append (local.get $out) (call $literal (local.get $name)))
    ${append(r, ">")})
  `;
}

function fields(r: Names): string {
  return `
  (func $fmt.fields (param $out (ref $Display)) (param $v eqref)
                    (param $t i32) (param $depth i32)
    (local $i i32) (local $seen i32) (local $key i32) (local $child eqref)
    ${append(r, "{")}
    (block $end (loop $more
      (br_if $end (i32.ge_u (local.get $i) (call $fieldCount (local.get $t))))
      (if (call $fmt.full (local.get $out)) (then (return)))
      (if (i32.eqz (call $fieldPrivate (local.get $t) (local.get $i)))
        (then
          (if (i32.eq (local.get $seen) (i32.const ${maxItems}))
            (then ${append(r, ", …")} (br $end)))
          (if (local.get $seen) (then ${append(r, ", ")}) (else ${append(r, " ")}))
          (local.set $key (call $fieldName (local.get $t) (local.get $i)))
          (call $fmt.append (local.get $out) (call $literal (local.get $key)))
          ${append(r, ": ")}
          (local.set $child (call $field (local.get $v) (local.get $key)))
          (call $fmt.write (local.get $out) (local.get $child)
            (select (call $type (local.get $child))
              (call $fieldType (local.get $t) (local.get $i))
              (call $fieldOptional (local.get $t) (local.get $i)))
            (local.get $depth))
          (local.set $seen (i32.add (local.get $seen) (i32.const 1)))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $more)))
    (if (local.get $seen) (then ${append(r, " }")}) (else ${append(r, "}")})))
  `;
}

function sequences(r: Names): string {
  return `
  (func $fmt.sequence (param $out (ref $Display)) (param $v eqref)
                      (param $t i32) (param $depth i32)
    (local $tuple i32) (local $bytes i32) (local $n i32) (local $i i32)
    (local.set $tuple (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Tuple})))
    (local.set $bytes (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Text})))
    (if (local.get $tuple)
      (then
        ${append(r, "(")}
        (local.set $v (call $values (local.get $v)))
        (local.set $n (call $len (local.get $v))))
      (else
        (if (i32.ne (call $typeName (local.get $t)) (i32.const ${r.id("Array")}))
          (then (call $fmt.append (local.get $out) (call $literal (call $typeName (local.get $t))))))
        ${append(r, "[")}
        (local.set $n (if (result i32) (local.get $bytes)
          (then (call $byteLen (local.get $v))) (else (call $size (local.get $v)))))))
    (block $end (loop $more
      (br_if $end (i32.ge_u (local.get $i) (local.get $n)))
      (if (call $fmt.full (local.get $out)) (then (return)))
      (if (i32.eq (local.get $i) (i32.const ${maxItems}))
        (then ${append(r, ", …")} (br $end)))
      (if (local.get $i) (then ${append(r, ", ")}))
      (if (local.get $bytes)
        (then (call $fmt.append (local.get $out)
          (call $formatInt (i64.extend_i32_u (call $byte (local.get $v) (local.get $i))))))
        (else (call $fmt.write (local.get $out)
          (if (result eqref) (local.get $tuple)
            (then (call $at (local.get $v) (local.get $i)))
            (else (call $item (local.get $v) (local.get $i))))
          (call $typeArg (local.get $t) (select (local.get $i) (i32.const 0) (local.get $tuple)))
          (local.get $depth))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $more)))
    (if (local.get $tuple) (then ${append(r, ")")}) (else ${append(r, "]")})))
  `;
}

function append(r: Names, text: string): string {
  if (text.length === 1 && text.charCodeAt(0) < 128)
    return `(call $fmt.byte (local.get $out) (i32.const ${text.charCodeAt(0)}))`;
  return `(call $fmt.append (local.get $out) (call $literal (i32.const ${r.id(text)})))`;
}
