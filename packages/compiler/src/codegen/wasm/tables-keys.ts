import { Kind, type Names } from "./contract.js";

/** A single iterative traversal gives equality and hashing identical notions
 * of shape, field order, optional payloads and key identity. Modes are ordinary
 * equality, key equality (NaNs match), and hashing. */
export function keyOperations(r: Names): string {
  return [
    entryPoints(),
    walk(),
    members(r),
    witnesses(r),
    scalarKeys(r),
    textKeys(),
  ].join("\n");
}

function entryPoints(): string {
  return `
    (func $equals (param $t i32) (param $a eqref) (param $b eqref) (param $key i32) (result i32)
      (call $key.walk (local.get $t) (local.get $a) (local.get $b) (local.get $key)))

    (func $hashKey (param $t i32) (param $a eqref) (result i32)
      (call $key.walk (local.get $t) (local.get $a) (ref.null eq) (i32.const 2)))

    (func $key.declared (param $s i32) (result i32)
      (local $t i32)
      (if (local.tee $t (call $siteArg (local.get $s) (i32.const 0)))
        (then (return (local.get $t))))
      (call $siteInput (local.get $s) (i32.const 0)))

    (func $op.equal (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (call $equals (call $key.declared (local.get $s))
        (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (i32.const 0))))
  `;
}

function walk(): string {
  return `
    (type $KeyWalk (struct
      (field $parent eqref)
      (field $shape i32)
      (field $left eqref)
      (field $right eqref)
      (field $length i32)
      (field $index (mut i32))
      (field $slot (mut i32))
      (field $hash (mut i32))))

    (func $key.walk (param $type i32) (param $a eqref) (param $b eqref) (param $mode i32) (result i32)
      (local $hashing i32) (local $kind i32) (local $shape i32) (local $target i32)
      (local $length i32) (local $i i32) (local $answer i32) (local $frame (ref null $KeyWalk))
      (local $leftTable (ref $Table)) (local $rightTable (ref $Table))
      (local $slot i32) (local $match i32) (local $hash i32)
      (local.set $hashing (i32.eq (local.get $mode) (i32.const 2)))
      (loop $visit
        (block $leaf
          (if (ref.is_null (local.get $a))
            (then
              (local.set $answer (ref.is_null (local.get $b)))
              (br $leaf)))
          (if (i32.and (i32.eqz (local.get $hashing)) (ref.is_null (local.get $b)))
            (then (return (i32.const 0))))
          (local.set $kind (call $kind (local.get $a)))
          (if (i32.eq (local.get $kind) (i32.const ${Kind.Scalar}))
            (then
              (local.set $answer (call $key.scalar (local.get $a) (local.get $b) (local.get $mode)))
              (br $leaf)))
          (if (i32.eq (local.get $kind) (i32.const ${Kind.Ref}))
            (then
              (local.set $answer (if (result i32) (local.get $hashing)
                (then (call $identity (local.get $a)))
                (else (ref.eq (local.get $a) (local.get $b)))))
              (br $leaf)))
          (if (i32.eq (local.get $kind) (i32.const ${Kind.Text}))
            (then
              (local.set $answer (if (result i32) (local.get $hashing)
                (then (call $key.hashText (local.get $a)))
                (else (call $key.sameText (local.get $a) (local.get $b)))))
              (br $leaf)))

          (local.set $shape (call $key.shape (local.get $type) (local.get $a) (local.get $hashing)))
          (local.set $length (call $key.count (local.get $shape) (local.get $a)))
          (if (local.get $hashing)
            (then
              (if (local.tee $target (call $hash (local.get $shape)))
                (then
                  (local.set $answer (call $key.customHash (local.get $target) (local.get $a)))
                  (br $leaf)))
              ;; Custom Eq can ignore any part of the value. Without a custom
              ;; hash it is only safe to use the type itself as the bucket.
              (local.set $answer (local.get $shape))
              (br_if $leaf (call $equality (local.get $shape))))
            (else
              (if (i32.ne (local.get $shape) (call $key.shape (local.get $type) (local.get $b) (i32.const 0)))
                (then (return (i32.const 0))))
              (if (local.tee $target (call $equality (local.get $shape)))
                (then
                  (local.set $answer (call $unbox.bool (call $sync (local.get $target)
                    (array.new_fixed $Vec 2 (local.get $a) (local.get $b)))))
                  (br $leaf)))
              (if (i32.ne (local.get $length) (call $key.count (local.get $shape) (local.get $b)))
                (then (return (i32.const 0))))
              (local.set $answer (i32.const 1))))
          (if (local.get $length)
            (then
              (local.set $frame (struct.new $KeyWalk (local.get $frame)
                (local.get $shape) (local.get $a) (local.get $b)
                (local.get $length) (i32.const 0) (i32.const 0) (local.get $answer))))))

        ;; Complete one child. On the first pass the new cursor has no child
        ;; result yet. Completed parent hashes fold into their own parent once.
        (loop $advanceKey
          (if (i32.eqz (i32.or (local.get $hashing) (local.get $answer)))
            (then (return (i32.const 0))))
          (if (ref.is_null (local.get $frame)) (then (return (local.get $answer))))
          (local.set $i (struct.get $KeyWalk $index (local.get $frame)))
          (if (i32.and (local.get $hashing) (i32.ne (local.get $i) (i32.const 0)))
            (then (struct.set $KeyWalk $hash (local.get $frame)
              (call $key.mix (struct.get $KeyWalk $hash (local.get $frame)) (local.get $answer)))))
          (if (i32.eq (local.get $i) (struct.get $KeyWalk $length (local.get $frame)))
            (then
              (local.set $answer (struct.get $KeyWalk $hash (local.get $frame)))
              (local.set $frame (ref.cast (ref null $KeyWalk)
                (struct.get $KeyWalk $parent (local.get $frame))))
              (br $advanceKey)))
          (struct.set $KeyWalk $index (local.get $frame) (i32.add (local.get $i) (i32.const 1)))
          (local.set $shape (struct.get $KeyWalk $shape (local.get $frame)))
          (local.set $a (struct.get $KeyWalk $left (local.get $frame)))
          ;; Table equality ignores slot order and capacity. Probe with
          ;; the stored hash and key equality (including matching NaNs).
          ;; Dict payloads then use the ordinary iterative equality walk.
          (if (i32.eq (call $kind (local.get $a)) (i32.const ${Kind.Table}))
            (then
              (local.set $leftTable (call $table (local.get $a)))
              (local.set $rightTable (call $table (struct.get $KeyWalk $right (local.get $frame))))
              (local.set $slot (call $table.nextSlot (local.get $leftTable)
                (struct.get $KeyWalk $slot (local.get $frame))))
              (local.set $hash (call $table.hashAt (local.get $leftTable) (local.get $slot)))
              (struct.set $KeyWalk $slot (local.get $frame) (i32.add (local.get $slot) (i32.const 1)))
              (local.set $match (call $table.probe (local.get $rightTable) (local.get $hash)
                (call $table.load (struct.get $Table $keys (local.get $leftTable)) (local.get $slot))
                (i32.const 0)))
              (if (i32.lt_s (local.get $match) (i32.const 0)) (then (return (i32.const 0))))
              (local.set $type (struct.get $Table $valueType (local.get $leftTable)))
              (br_if $advanceKey (i32.eqz (local.get $type)))
              (local.set $a (call $table.load (struct.get $Table $values (local.get $leftTable)) (local.get $slot)))
              (local.set $b (call $table.load (struct.get $Table $values (local.get $rightTable)) (local.get $match)))
              (br $visit)))
          (local.set $type (call $key.memberType (local.get $shape) (local.get $a) (local.get $i)))
          (local.set $a (call $key.member (local.get $shape) (local.get $a) (local.get $i)))
          (if (i32.eqz (local.get $hashing))
            (then (local.set $b (call $key.member (local.get $shape)
              (struct.get $KeyWalk $right (local.get $frame)) (local.get $i)))))
          ;; The declared type of an optional field describes its payload.
          ;; Compare presence independently so Some(void) remains distinct.
          (if (call $fieldOptional (local.get $shape) (local.get $i))
            (then
              (if (i32.eqz (local.get $hashing))
                (then
                  (if (i32.ne (call $key.absent (local.get $a)) (call $key.absent (local.get $b)))
                    (then (return (i32.const 0))))
                  (local.set $b (call $key.payload (local.get $b)))))
              (local.set $a (call $key.payload (local.get $a)))))
          (br $visit)))
      unreachable)
  `;
}

function members(r: Names): string {
  return `
    ;; Width projections use the declared field list. Unions use the actual
    ;; nominal variant, including all of its concrete type arguments.
    (func $key.shape (param $t i32) (param $v eqref) (param $hashing i32) (result i32)
      (local $tag i32)
      (local.set $tag (call $typeKind (local.get $t)))
      ;; A custom witness on the family takes precedence over variant dispatch.
      (if (i32.eq (local.get $tag) (i32.const ${r.id("union")}))
        (then
          (if (call $equality (local.get $t)) (then (return (local.get $t))))
          (if (local.get $hashing) (then
            (if (call $hash (local.get $t)) (then (return (local.get $t))))))))
      (if (i32.or (i32.eqz (local.get $tag)) (i32.eq (local.get $tag) (i32.const ${r.id("union")})))
        (then (return (call $canonical (call $type (local.get $v))))))
      (call $canonical (local.get $t)))

    (func $key.count (param $t i32) (param $v eqref) (result i32)
      (local $kind i32)
      (local.set $kind (call $kind (local.get $v)))
      (if (i32.eq (local.get $kind) (i32.const ${Kind.Table}))
        (then (return (call $table.size (local.get $v)))))
      (if (ref.test (ref $Ring) (local.get $v))
        (then (return (call $size (local.get $v)))))
      ;; Built-in ranges store bounds and inclusivity in the record payload.
      (if (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Tuple}))
            (i32.and (i32.eq (local.get $kind) (i32.const ${Kind.Record}))
              (i32.eq (call $typeKind (local.get $t)) (i32.const ${r.id("builtin")}))))
        (then (return (call $len (call $values (local.get $v))))))
      (call $fieldCount (local.get $t)))

    (func $key.member (param $t i32) (param $v eqref) (param $i i32) (result eqref)
      (local $kind i32)
      (local.set $kind (call $kind (local.get $v)))
      (if (ref.test (ref $Ring) (local.get $v))
        (then (return (call $item (local.get $v) (local.get $i)))))
      (if (i32.or (i32.eq (local.get $kind) (i32.const ${Kind.Tuple}))
            (i32.eq (call $typeKind (local.get $t)) (i32.const ${r.id("builtin")})))
        (then (return (call $at (call $values (local.get $v)) (local.get $i)))))
      (call $field (local.get $v) (call $fieldName (local.get $t) (local.get $i))))

    (func $key.memberType (param $t i32) (param $v eqref) (param $i i32) (result i32)
      (if (ref.test (ref $Ring) (local.get $v))
        (then (return (call $typeArg (local.get $t) (i32.const 0)))))
      (if (i32.eq (call $kind (local.get $v)) (i32.const ${Kind.Tuple}))
        (then (return (call $typeArg (local.get $t) (local.get $i)))))
      (call $fieldType (local.get $t) (local.get $i)))

    (func $key.absent (param $v eqref) (result i32)
      (i32.eq (call $type (local.get $v)) (i32.const ${r.id("None")})))

    (func $key.payload (param $v eqref) (result eqref)
      (if (call $key.absent (local.get $v)) (then (return (ref.null eq))))
      (call $field (local.get $v) (i32.const ${r.id("value")})))
  `;
}

function witnesses(r: Names): string {
  return `
    (func $key.mix (param $state i32) (param $value i32) (result i32)
      (i32.mul (i32.xor (local.get $state) (local.get $value)) (i32.const 0x01000193)))

    (func $key.sink (param $v eqref) (result (ref $Ints))
      (ref.cast (ref $Ints) (call $data (local.get $v))))

    (func $key.customHash (param $target i32) (param $value eqref) (result i32)
      (local $sink eqref)
      (local.set $sink (call $obj (i32.const ${Kind.Hasher}) (i32.const ${r.id("Hasher")})
        (array.new_fixed $Ints 1 (i32.const 0x811c9dc5))))
      (drop (call $sync (local.get $target) (array.new_fixed $Vec 2 (local.get $value) (local.get $sink))))
      (array.get $Ints (call $key.sink (local.get $sink)) (i32.const 0)))

    (func $op.hash_value (param $s i32) (param $a eqref) (result eqref)
      (local $sink (ref null $Ints)) (local $hash i32)
      (local.set $sink (call $key.sink (call $at (local.get $a) (i32.const 1))))
      (local.set $hash (call $hashKey (call $key.declared (local.get $s))
        (call $at (local.get $a) (i32.const 0))))
      (array.set $Ints (local.get $sink) (i32.const 0)
        (call $key.mix (array.get $Ints (local.get $sink) (i32.const 0)) (local.get $hash)))
      (ref.null eq))

    (func $op.hasher_bytes (param $s i32) (param $a eqref) (result eqref)
      (local $sink (ref $Ints))
      (local.set $sink (call $key.sink (call $at (local.get $a) (i32.const 0))))
      (array.set $Ints (local.get $sink) (i32.const 0)
        (call $key.mixBytes (array.get $Ints (local.get $sink) (i32.const 0))
          (call $at (local.get $a) (i32.const 1))))
      (ref.null eq))

    (func $op.hasher_write (param $s i32) (param $a eqref) (result eqref)
      (local $sink (ref null $Ints)) (local $hash i32) (local $bytes eqref) (local $i i32) (local $byte i32)
      (local.set $sink (call $key.sink (call $at (local.get $a) (i32.const 0))))
      (local.set $hash (array.get $Ints (local.get $sink) (i32.const 0)))
      (local.set $bytes (call $at (local.get $a) (i32.const 1)))
      (block $done
        (loop $write
          (br_if $done (i32.ge_u (local.get $i) (call $size (local.get $bytes))))
          (local.set $byte (call $unbox.i32 (call $item (local.get $bytes) (local.get $i))))
          (if (i32.gt_u (local.get $byte) (i32.const 255))
            (then (call $fail (local.get $s) (i32.const ${r.id("Hasher byte is out of range")}))))
          (local.set $hash (call $key.mix (local.get $hash) (local.get $byte)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $write)))
      (array.set $Ints (local.get $sink) (i32.const 0) (local.get $hash))
      (ref.null eq))
  `;
}

function scalarKeys(r: Names): string {
  return `
    ;; Probing masks off the high bits. Mix them into low bits for strided
    ;; integers and integral floats, whose low bits can all be identical.
    (func $key.integer (param $x i32) (result i32)
      (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
        (i32.const 0x9e3779b1)))
      (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))

    (func $key.wide (param $x i64) (result i32)
      (call $key.integer (i32.xor (i32.wrap_i64 (local.get $x))
        (i32.wrap_i64 (i64.shr_u (local.get $x) (i64.const 32))))))

    (func $key.scalar (param $a eqref) (param $b eqref) (param $mode i32) (result i32)
      (local $t i32) (local $hashing i32) (local $n i32)
      (local $x32 f32) (local $y32 f32) (local $x64 f64) (local $y64 f64)
      (local.set $t (call $type (local.get $a)))
      (local.set $hashing (i32.eq (local.get $mode) (i32.const 2)))
      (if (i32.eqz (local.get $hashing))
        (then (if (i32.ne (local.get $t) (call $type (local.get $b))) (then (return (i32.const 0))))))
      ${["i32", "bool"]
        .map(
          (t) => `
      (if (i32.eq (local.get $t) (i32.const ${r.id(t)}))
        (then
          (local.set $n (call $unbox.${t} (local.get $a)))
          (if (local.get $hashing)
            (then (return (call $key.integer (local.get $n)))))
          (return (i32.eq (local.get $n) (call $unbox.${t} (local.get $b))))))`,
        )
        .join("")}
      (if (i32.eq (local.get $t) (i32.const ${r.id("i64")}))
        (then
          (if (local.get $hashing)
            (then (return (call $key.wide (call $unbox.i64 (local.get $a))))))
          (return (i64.eq (call $unbox.i64 (local.get $a)) (call $unbox.i64 (local.get $b))))))

      ;; A dictionary key treats both zero signs alike and all NaNs alike.
      ;; Ordinary equality retains the native IEEE result for NaNs.
      ${[32, 64]
        .map(
          (w) => `
      (if (i32.eq (local.get $t) (i32.const ${r.id("f" + w)}))
        (then
          (local.set $x${w} (call $unbox.f${w} (local.get $a)))
          (if (local.get $hashing)
            (then
              (if (f${w}.eq (local.get $x${w}) (f${w}.const 0)) (then (return (i32.const 0))))
              (if (f${w}.ne (local.get $x${w}) (local.get $x${w})) (then (return (i32.const 0x7fc00000))))
              (return (call $key.${w === 32 ? "integer" : "wide"} (i${w}.reinterpret_f${w} (local.get $x${w}))))))
          (local.set $y${w} (call $unbox.f${w} (local.get $b)))
          (return (i32.or (f${w}.eq (local.get $x${w}) (local.get $y${w}))
            (i32.and (local.get $mode)
              (i32.and (f${w}.ne (local.get $x${w}) (local.get $x${w}))
                       (f${w}.ne (local.get $y${w}) (local.get $y${w}))))))))`,
        )
        .join("")}
      unreachable)
  `;
}

function textKeys(): string {
  return `
    ;; Text keys may be slices of a larger buffer. Check the length once
    ;; and walk precisely that range, including embedded zeros.
    (func $key.hashText (param $a eqref) (result i32)
      (call $key.mixBytes (i32.const 0x811c9dc5) (local.get $a)))

    (func $key.mixBytes (param $hash i32) (param $a eqref) (result i32)
      (local $span (ref $TextSpan)) (local $bytes (ref $Bytes))
      (local $end i32) (local $i i32)
      (local.set $span (call $text.span (local.get $a)))
      (local.set $bytes (struct.get $TextSpan $bytes (local.get $span)))
      (local.set $i (struct.get $TextSpan $start (local.get $span)))
      (local.set $end (i32.add (local.get $i) (struct.get $TextSpan $length (local.get $span))))
      (loop $next
        (if (i32.ge_u (local.get $i) (local.get $end)) (then (return (local.get $hash))))
        (local.set $hash (call $key.mix (local.get $hash)
          (array.get_u $Bytes (local.get $bytes) (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next))
      unreachable)

    (func $key.sameText (param $a eqref) (param $b eqref) (result i32)
      (local $x (ref $TextSpan)) (local $y (ref $TextSpan))
      (local $left (ref $Bytes)) (local $right (ref $Bytes))
      (local $n i32) (local $i i32) (local $j i32)
      (if (ref.eq (local.get $a) (local.get $b)) (then (return (i32.const 1))))
      (local.set $x (call $text.span (local.get $a)))
      (local.set $y (call $text.span (local.get $b)))
      (local.set $n (struct.get $TextSpan $length (local.get $x)))
      (if (i32.ne (local.get $n) (struct.get $TextSpan $length (local.get $y))) (then (return (i32.const 0))))
      (local.set $left (struct.get $TextSpan $bytes (local.get $x)))
      (local.set $right (struct.get $TextSpan $bytes (local.get $y)))
      (local.set $i (struct.get $TextSpan $start (local.get $x)))
      (local.set $j (struct.get $TextSpan $start (local.get $y)))
      (loop $next
        (if (i32.eqz (local.get $n)) (then (return (i32.const 1))))
        (if (i32.ne (array.get_u $Bytes (local.get $left) (local.get $i))
                    (array.get_u $Bytes (local.get $right) (local.get $j)))
          (then (return (i32.const 0))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $next))
      unreachable)
  `;
}
