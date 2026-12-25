import type { Names } from "./contract.js";
import { keyOperations } from "./tables-keys.js";
import { edits } from "./tables-edit.js";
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
    edits,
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
      (call $table.insert (local.get $place) (local.get $key) (ref.null eq) (i32.const 0)))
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
    (func $table.insert (param $place eqref) (param $key eqref) (param $value eqref)
        (param $replace i32) (result i32)
      (local $source eqref) (local $t (ref null $Table)) (local $i i32)
      (local $hash i32)
      (local.set $source (call $read (local.get $place)))
      (local.set $t (call $table (local.get $source)))
      (local.set $hash (call $table.hash (local.get $t) (local.get $key)))
      (local.set $i (call $table.probe (local.get $t) (local.get $hash) (local.get $key) (i32.const 0)))
      (if (i32.ge_s (local.get $i) (i32.const 0))
        (then
          ;; A duplicate set member or a failed try_insert leaves even
          ;; a shared table untouched. Replacements never grow the table.
          (if (local.get $replace)
            (then
              (local.set $t (call $table.writable (local.get $place) (local.get $source) (i32.const 0)))
              (call $table.store (struct.get $Table $values (local.get $t))
                (local.get $i) (call $copy (local.get $value)))))
          (return (i32.const 0))))
      (call $table.add (local.get $place) (local.get $source) (local.get $hash) (local.get $i)
        (local.get $key) (call $copy (local.get $value)))
      (i32.const 1))

    ;; The original lookup supplied a vacant slot and an owned value.
    ;; Only growth can invalidate that slot. Reuse the hash in that case.
    (func $table.add (param $place eqref) (param $source eqref) (param $hash i32)
        (param $i i32) (param $key eqref) (param $value eqref)
      (local $t (ref $Table)) (local $size i32) (local $grow i32)
      (local.set $t (call $table (local.get $source)))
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
          (local.get $i) (local.get $value))))
      (struct.set $Table $count (local.get $t) (i32.add (local.get $size) (i32.const 1))))

    (func $op.dict_set (param $s i32) (param $a eqref) (result eqref)
      (drop (call $table.insert (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (call $at (local.get $a) (i32.const 2)) (i32.const 1)))
      (ref.null eq))

    (func $op.dict_try_insert (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (call $table.insert (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (call $at (local.get $a) (i32.const 2)) (i32.const 0))))

    (func $op.set_insert (param $s i32) (param $a eqref) (result eqref)
      (call $box.bool (call $table.insert (call $at (local.get $a) (i32.const 0))
        (call $at (local.get $a) (i32.const 1)) (ref.null eq) (i32.const 0))))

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
    (func $op.dict_keys (param $s i32) (param $a eqref) (result eqref)
      (call $table.project (call $siteType (local.get $s))
        (call $table (call $at (local.get $a) (i32.const 0))) (i32.const 0)))

    (func $op.dict_values (param $s i32) (param $a eqref) (result eqref)
      (call $table.project (call $siteType (local.get $s))
        (call $table (call $at (local.get $a) (i32.const 0))) (i32.const 1)))

    ;; One exact allocation and one column in cursor order. Share only
    ;; extracted values. No cursor or table snapshot survives the scan.
    (func $table.project (param $type i32) (param $t (ref $Table)) (param $values i32) (result eqref)
      (local $column eqref) (local $out (ref array)) (local $count i32) (local $i i32) (local $slot i32)
      (local.set $count (struct.get $Table $count (local.get $t)))
      (local.set $column (select (result eqref) (struct.get $Table $values (local.get $t))
        (struct.get $Table $keys (local.get $t)) (local.get $values)))
      (local.set $out (call $slots.forType (local.get $type) (local.get $count)))
      (block $done (loop $scan
        (br_if $done (i32.eq (local.get $i) (local.get $count)))
        (if (call $table.hashAt (local.get $t) (local.get $slot))
          (then
            (call $slots.store (local.get $out) (local.get $i)
              (call $copy (call $table.load (local.get $column) (local.get $slot))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))))
        (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
        (br $scan)))
      (call $array.wrap (local.get $type) (local.get $out)))

    (func $table.nextSlot (param $t (ref $Table)) (param $slot i32) (result i32)
      (local $limit i32)
      (local.set $limit (call $table.capacity (local.get $t)))
      (if (i32.eqz (struct.get $Table $count (local.get $t))) (then (return (local.get $limit))))
      (loop $empty
        (if (i32.ge_u (local.get $slot) (local.get $limit)) (then (return (local.get $limit))))
        (if (call $table.hashAt (local.get $t) (local.get $slot)) (then (return (local.get $slot))))
        (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
        (br $empty))
      unreachable)

    ${["key", "value"]
      .map(
        (column) => `
    (func $op.dict_next_${column} (param $s i32) (param $a eqref) (result eqref)
      (local $t (ref $Table)) (local $place eqref) (local $slot i32)
      (local.set $t (call $table (call $at (local.get $a) (i32.const 0))))
      (local.set $place (call $at (local.get $a) (i32.const 1)))
      (local.set $slot (call $table.nextSlot (local.get $t) (call $read.i32 (local.get $place))))
      (if (i32.eq (local.get $slot) (call $table.capacity (local.get $t)))
        (then (call $write.i32 (local.get $place) (local.get $slot)) (return (call $none))))
      (call $write.i32 (local.get $place) (i32.add (local.get $slot) (i32.const 1)))
      (call $some (local.get $s) (call $copy (call $table.load
        (struct.get $Table $${column}s (local.get $t)) (local.get $slot)))))`,
      )
      .join("")}

    (func $tableNext (param $entry i32) (param $source eqref)
        (param $place eqref) (param $slot i32) (param $s i32) (result eqref)
      (local $t (ref $Table)) (local $key eqref)
      (local.set $t (call $table (local.get $source)))
      (local.set $slot (call $table.nextSlot (local.get $t) (local.get $slot)))
      (if (i32.eq (local.get $slot) (call $table.capacity (local.get $t)))
        (then
          ;; Do not rescan the empty tail of a sparse snapshot.
          (call $advance (local.get $place) (call $box.i32 (local.get $slot)) (i32.const 1))
          (return (call $none))))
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
