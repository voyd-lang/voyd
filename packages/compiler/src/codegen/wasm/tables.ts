import type { Names } from "./contract.js";
import { keyOperations } from "./tables-keys.js";
import { storage } from "./tables-storage.js";

/** Dictionaries and sets share probing, updates and iteration. The absence
 * of a value column distinguishes a set even when the stored value is void. */
export function tables(r: Names): string {
  return [
    storage(r),
    keyOperations(r),
    constructors(r),
    lookups(r),
    mutations(),
    traversal(r),
  ].join("\n");
}

function constructors(r: Names): string {
  return `
    (func $table.arg (param $s i32) (param $i i32) (result i32)
      (local $id i32)
      (if (local.tee $id (call $siteArg (local.get $s) (local.get $i)))
        (then (return (local.get $id))))
      (call $typeArg (call $siteType (local.get $s)) (local.get $i)))

    (func $op.dict_new (param $s i32) (param $a eqref) (result eqref)
      (call $table.allocate (call $siteType (local.get $s))
        (call $table.arg (local.get $s) (i32.const 0))
        (call $table.arg (local.get $s) (i32.const 1)) (i32.const 8)))

    ;; Round entry count up to the smallest table that satisfies its load
    ;; limit. Reject negative counts and shifts past the last positive power.
    (func $op.dict_capacity_new (param $s i32) (param $a eqref) (result eqref)
      (local $n i32) (local $slots i32)
      (local.set $n (call $unbox.i32 (call $at (local.get $a) (i32.const 0))))
      (if (i32.gt_u (local.get $n) (call $table.limit (i32.const 0x40000000)))
        (then (call $fail (local.get $s) (i32.const ${r.id("Dict capacity out of range")}))))
      (local.set $slots (i32.const 8))
      (loop $grow
        (if (i32.gt_u (local.get $n) (call $table.limit (local.get $slots)))
          (then (local.set $slots (i32.shl (local.get $slots) (i32.const 1)))
            (br $grow))))
      (call $table.allocate (call $siteType (local.get $s))
        (call $table.arg (local.get $s) (i32.const 0))
        (call $table.arg (local.get $s) (i32.const 1)) (local.get $slots)))

    (func $op.set_new (param $s i32) (param $a eqref) (result eqref)
      (call $table.allocate (call $siteType (local.get $s))
        (call $table.arg (local.get $s) (i32.const 0)) (i32.const 0) (i32.const 8)))

    ;; The codecs need a set of field names without a source-level call site.
    (func $stringSet (result eqref)
      (call $cell (call $table.allocate (i32.const ${r.id("Set<String>")})
        (i32.const ${r.id("String")}) (i32.const 0) (i32.const 8))))

    (func $stringSetInsert (param $place eqref) (param $key eqref) (result i32)
      (call $table.insert (local.get $place) (local.get $key) (ref.null eq)))
  `;
}

function lookups(r: Names): string {
  return `
    (func $table.hash (param $t (ref null $Table)) (param $key eqref) (result i32)
      (local $hash i32)
      (local.set $hash (if (result i32) (ref.test (ref $Ints) (struct.get $Table $keys (local.get $t)))
        (then (call $key.integer (call $unbox.i32 (local.get $key))))
        (else (if (result i32) (i32.eq (struct.get $Table $keyType (local.get $t)) (i32.const ${r.id("String")}))
          (then (call $key.hashText (local.get $key)))
          (else (call $hashKey (struct.get $Table $keyType (local.get $t)) (local.get $key)))))))
      (select (local.get $hash) (i32.const 1) (local.get $hash)))

    (func $table.find (param $t (ref null $Table)) (param $key eqref) (result i32)
      (call $table.probe (local.get $t) (call $table.hash (local.get $t) (local.get $key))
        (local.get $key) (i32.const 0)))

    (func $table.size (param $source eqref) (result i32)
      (struct.get $Table $count (call $table (local.get $source))))

    (func $table.index (param $source eqref) (param $key eqref) (result i32)
      (call $table.find (call $table (local.get $source)) (local.get $key)))

    (func $table.item (param $source eqref) (param $index i32) (result eqref)
      (call $table.load (struct.get $Table $values (call $table (local.get $source))) (local.get $index)))

    (func $op.dict_len (param $s i32) (param $a eqref) (result eqref)
      (call $box.i32 (call $table.size (call $at (local.get $a) (i32.const 0)))))

    (func $op.set_len (param $s i32) (param $a eqref) (result eqref)
      (call $op.dict_len (local.get $s) (local.get $a)))

    (func $op.dict_contains (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (i32.ge_s
        (call $table.index (call $at (local.get $a) (i32.const 0))
          (call $at (local.get $a) (i32.const 1))) (i32.const 0))))

    (func $op.set_contains (param $s i32) (param $a eqref) (result eqref)
      (call $op.dict_contains (local.get $s) (local.get $a)))

    (func $op.dict_get (param $s i32) (param $a eqref) (result eqref)
      (local $t (ref null $Table)) (local $i i32)
      (local.set $t (call $table (call $at (local.get $a) (i32.const 0))))
      (local.set $i (call $table.find (local.get $t) (call $at (local.get $a) (i32.const 1))))
      (if (i32.lt_s (local.get $i) (i32.const 0)) (then (return (call $none))))
      (call $some (local.get $s) (call $copy (call $table.load
        (struct.get $Table $values (local.get $t)) (local.get $i)))))
  `;
}

function mutations(): string {
  return `
    (func $table.insert (param $place eqref) (param $key eqref) (param $value eqref) (result i32)
      (local $source eqref) (local $t (ref null $Table)) (local $i i32)
      (local $hash i32) (local $grow i32) (local $size i32)
      (local.set $source (call $read (local.get $place)))
      (local.set $t (call $table (local.get $source)))
      (local.set $hash (call $table.hash (local.get $t) (local.get $key)))
      (local.set $i (call $table.probe (local.get $t) (local.get $hash) (local.get $key) (i32.const 0)))
      (if (i32.ge_s (local.get $i) (i32.const 0))
        (then
          ;; Replacing an existing key never grows the table. Inserting a
          ;; duplicate into a set leaves even a shared table untouched.
          (if (struct.get $Table $valueType (local.get $t))
            (then
              (local.set $t (call $table.writable (local.get $place) (local.get $source) (i32.const 0)))
              (call $table.store (struct.get $Table $values (local.get $t))
                (local.get $i) (call $copy (local.get $value)))))
          (return (i32.const 0))))
      (local.set $size (struct.get $Table $count (local.get $t)))
      (local.set $grow (i32.ge_u (local.get $size)
        (call $table.limit (call $table.capacity (local.get $t)))))
      (local.set $t (call $table.writable (local.get $place) (local.get $source) (local.get $grow)))
      (if (local.get $grow)
        (then (local.set $i (call $table.probe (local.get $t)
          (local.get $hash) (ref.null eq) (i32.const 1)))))
      (local.set $i (i32.xor (local.get $i) (i32.const -1)))
      (array.set $Ints (struct.get $Table $hashes (local.get $t)) (local.get $i) (local.get $hash))
      (call $table.store (struct.get $Table $keys (local.get $t)) (local.get $i)
        (call $copy (local.get $key)))
      (if (struct.get $Table $valueType (local.get $t))
        (then (call $table.store (struct.get $Table $values (local.get $t))
          (local.get $i) (call $copy (local.get $value)))))
      (struct.set $Table $count (local.get $t) (i32.add (local.get $size) (i32.const 1)))
      (i32.const 1))

    (func $op.dict_set (param $s i32) (param $a eqref) (result eqref)
      (drop (call $table.insert (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (call $at (local.get $a) (i32.const 2))))
      (ref.null eq))

    (func $op.set_insert (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (call $table.insert (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (ref.null eq))))

    (func $table.remove (param $s i32) (param $a eqref) (param $set i32) (result eqref)
      (local $place eqref) (local $source eqref) (local $t (ref null $Table))
      (local $i i32) (local $result eqref)
      (local.set $place (call $at (local.get $a) (i32.const 0)))
      (local.set $source (call $read (local.get $place)))
      (local.set $t (call $table (local.get $source)))
      (local.set $i (call $table.find (local.get $t) (call $at (local.get $a) (i32.const 1))))
      (if (i32.lt_s (local.get $i) (i32.const 0))
        (then (return (if (result eqref) (local.get $set)
          (then (call $box.bool (i32.const 0))) (else (call $none))))))
      (local.set $t (call $table.writable (local.get $place) (local.get $source) (i32.const 0)))
      (local.set $result (if (result eqref) (local.get $set)
        (then (call $box.bool (i32.const 1)))
        (else (call $some (local.get $s) (call $table.load
          (struct.get $Table $values (local.get $t)) (local.get $i))))))
      (call $table.delete (local.get $t) (local.get $i))
      (local.get $result))

    (func $op.dict_remove (param $s i32) (param $a eqref) (result eqref)
      (call $table.remove (local.get $s) (local.get $a) (i32.const 0)))

    (func $op.set_remove (param $s i32) (param $a eqref) (result eqref)
      (call $table.remove (local.get $s) (local.get $a) (i32.const 1)))
  `;
}

function traversal(r: Names): string {
  return `
    (func $tableNext (param $entry i32) (param $source eqref)
        (param $place eqref) (param $slot i32) (param $s i32) (result eqref)
      (local $t (ref null $Table)) (local $key eqref)
      (local.set $t (call $table (local.get $source)))
      (if (i32.eqz (struct.get $Table $count (local.get $t))) (then (return (call $none))))
      (loop $empty
        (if (i32.ge_u (local.get $slot) (call $table.capacity (local.get $t)))
          (then
            ;; A sparse table can have a long run of trailing empty slots.
            ;; Subsequent calls on this cursor need not scan them again.
            (call $advance (local.get $place) (call $box.i32 (local.get $slot)) (i32.const 1))
            (return (call $none))))
        (if (i32.eqz (call $table.hashAt (local.get $t) (local.get $slot)))
          (then
            (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
            (br $empty))))
      (call $advance (local.get $place)
        (call $box.i32 (i32.add (local.get $slot) (i32.const 1))) (i32.const 0))
      (local.set $key (call $copy (call $table.load
        (struct.get $Table $keys (local.get $t)) (local.get $slot))))
      (if (i32.eqz (struct.get $Table $valueType (local.get $t)))
        (then (return (call $some (local.get $s) (local.get $key)))))
      (call $some (local.get $s)
        (call $record (local.get $entry)
          (array.new_fixed $Vec 2
            (call $box.i32 (i32.const ${r.id("key")})) (call $box.i32 (i32.const ${r.id("value")})))
          (array.new_fixed $Vec 2 (local.get $key)
            (call $copy (call $table.load (struct.get $Table $values (local.get $t))
              (local.get $slot)))))))
  `;
}
