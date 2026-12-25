import { Kind, type Names } from "./contract.js";

/** A table contains one hash column and one column per stored component.
 * The set layout has no value column. Hash zero is reserved for empty slots.
 * Capacities are powers of two with at least a quarter of the slots free. */
export function storage(r: Names): string {
  return `
    (type $Table (struct
      (field $keyType i32)
      (field $valueType i32)
      (field $count (mut i32))
      (field $hashes (ref $Ints))
      (field $keys eqref)
      (field $values eqref)))

    (func $table (param $v eqref) (result (ref $Table))
      (ref.cast (ref $Table) (call $data (local.get $v))))

    (func $table.capacity (param $t (ref null $Table)) (result i32)
      (array.len (struct.get $Table $hashes (local.get $t))))

    (func $table.limit (param $capacity i32) (result i32)
      (i32.mul (i32.shr_u (local.get $capacity) (i32.const 2)) (i32.const 3)))

    (func $table.slots (param $type i32) (param $n i32) (result eqref)
      (if (i32.eqz (local.get $type)) (then (return (ref.null eq))))
      (if (result eqref) (i32.eq (local.get $type) (i32.const ${r.id("i32")}))
        (then (array.new_default $Ints (local.get $n)))
        (else (call $vec (local.get $n)))))

    (func $table.allocate (param $type i32) (param $key i32) (param $value i32)
        (param $n i32) (result eqref)
      (local $t (ref null $Table))
      (local.set $t (struct.new $Table (local.get $key) (local.get $value)
        (i32.const 0) (array.new_default $Ints (local.get $n))
        (call $table.slots (local.get $key) (local.get $n))
        (call $table.slots (local.get $value) (local.get $n))))
      ${r.instrument ? "(call $table.allocated (local.get $t))" : ""}
      (call $obj (i32.const ${Kind.Table}) (local.get $type) (local.get $t)))

    (func $table.load (param $slots eqref) (param $i i32) (result eqref)
      (if (result eqref) (ref.test (ref $Ints) (local.get $slots))
        (then (call $box.i32 (array.get $Ints
          (ref.cast (ref $Ints) (local.get $slots)) (local.get $i))))
        (else (call $at (local.get $slots) (local.get $i)))))

    (func $table.store (param $slots eqref) (param $i i32) (param $value eqref)
      (if (ref.test (ref $Ints) (local.get $slots))
        (then (array.set $Ints (ref.cast (ref $Ints) (local.get $slots))
          (local.get $i) (call $unbox.i32 (local.get $value))))
        (else (call $put (local.get $slots) (local.get $i) (local.get $value)))))

    ;; Only references require clearing. The hash column decides liveness.
    (func $table.clear (param $slots eqref) (param $i i32)
      (if (ref.test (ref $Vec) (local.get $slots))
        (then (call $put (local.get $slots) (local.get $i) (ref.null eq)))))

    (func $table.copyColumn (param $dst eqref) (param $to i32)
        (param $src eqref) (param $from i32) (param $n i32)
      (if (ref.is_null (local.get $src)) (then (return)))
      (if (ref.test (ref $Ints) (local.get $src))
        (then (array.copy $Ints $Ints
          (ref.cast (ref $Ints) (local.get $dst)) (local.get $to)
          (ref.cast (ref $Ints) (local.get $src)) (local.get $from) (local.get $n)))
        (else (array.copy $Vec $Vec
          (ref.cast (ref $Vec) (local.get $dst)) (local.get $to)
          (ref.cast (ref $Vec) (local.get $src)) (local.get $from) (local.get $n)))))

    (func $table.move (param $dst (ref null $Table)) (param $to i32)
        (param $src (ref null $Table)) (param $from i32) (param $n i32)
      ${["hashes", "keys", "values"]
        .map(
          (column) => `
      (call $table.copyColumn (struct.get $Table $${column} (local.get $dst)) (local.get $to)
        (struct.get $Table $${column} (local.get $src)) (local.get $from) (local.get $n))`,
        )
        .join("")})

    (func $table.hashAt (param $t (ref null $Table)) (param $i i32) (result i32)
      (array.get $Ints (struct.get $Table $hashes (local.get $t)) (local.get $i)))

    ;; A successful integer lookup never has to allocate a scalar box for
    ;; the stored key. Reference columns use normal structural comparison.
    (func $table.matches (param $t (ref null $Table)) (param $i i32) (param $key eqref) (result i32)
      (local $keys eqref)
      (local.set $keys (struct.get $Table $keys (local.get $t)))
      (if (ref.test (ref $Ints) (local.get $keys))
        (then (return (i32.eq
          (array.get $Ints (ref.cast (ref $Ints) (local.get $keys)) (local.get $i))
          (call $unbox.i32 (local.get $key))))))
      (if (i32.eq (struct.get $Table $keyType (local.get $t)) (i32.const ${r.id("String")}))
        (then (return (call $key.sameText (call $at (local.get $keys) (local.get $i)) (local.get $key)))))
      (call $equals (struct.get $Table $keyType (local.get $t))
        (call $at (local.get $keys) (local.get $i)) (local.get $key) (i32.const 1)))

    ;; A missing key returns the bitwise complement of its insertion slot.
    ;; Rehashing skips equality for known-distinct keys.
    (func $table.probe (param $t (ref null $Table)) (param $hash i32)
        (param $key eqref) (param $rehash i32) (result i32)
      (local $mask i32) (local $i i32) (local $h i32)
      (local.set $mask (i32.sub (call $table.capacity (local.get $t)) (i32.const 1)))
      (local.set $i (i32.and (local.get $hash) (local.get $mask)))
      (loop $probe
        (local.set $h (call $table.hashAt (local.get $t) (local.get $i)))
        (if (i32.eqz (local.get $h))
          (then (return (i32.xor (local.get $i) (i32.const -1)))))
        (if (i32.and (i32.eq (local.get $h) (local.get $hash)) (i32.eqz (local.get $rehash)))
          (then
            (if (call $table.matches (local.get $t) (local.get $i) (local.get $key))
              (then (return (local.get $i))))))
        (local.set $i (i32.and (i32.add (local.get $i) (i32.const 1)) (local.get $mask)))
        (br $probe))
      unreachable)

    (func $table.rehash (param $dst (ref null $Table)) (param $src (ref null $Table))
      (local $i i32) (local $h i32) (local $to i32)
      (loop $rehash
        (if (local.tee $h (call $table.hashAt (local.get $src) (local.get $i)))
          (then
            (local.set $to (i32.xor (i32.const -1)
              (call $table.probe (local.get $dst) (local.get $h) (ref.null eq) (i32.const 1))))
            (call $table.move (local.get $dst) (local.get $to)
              (local.get $src) (local.get $i) (i32.const 1))))
        (br_if $rehash (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1)))
          (call $table.capacity (local.get $src))))))

    ;; A detach preserves every slot index so that a prior lookup stays valid.
    ;; A detached table that also needs to grow copies live entries only once.
    (func $table.writable (param $place eqref) (param $value eqref) (param $grow i32)
        (result (ref $Table))
      (local $old (ref $Table))
      (local.set $old (call $table (local.get $value)))
      (if (i32.eqz (i32.or (call $shared (local.get $value)) (local.get $grow)))
        (then (return (local.get $old))))
      (return_call $table.resize (local.get $place) (local.get $value)
        (i32.shl (call $table.capacity (local.get $old)) (local.get $grow))))

    (func $table.resize (param $place eqref) (param $value eqref) (param $capacity i32) (result (ref $Table))
      (local $old (ref $Table)) (local $new (ref $Table)) (local $copy eqref) (local $shared i32)
      (local.set $old (call $table (local.get $value)))
      (local.set $shared (call $shared (local.get $value)))
      (local.set $copy (call $table.allocate (call $type (local.get $value))
        (struct.get $Table $keyType (local.get $old))
        (struct.get $Table $valueType (local.get $old))
        (local.get $capacity)))
      (local.set $new (call $table (local.get $copy)))
      (if (i32.ne (local.get $capacity) (call $table.capacity (local.get $old)))
        (then (call $table.rehash (local.get $new) (local.get $old)))
        (else (call $table.move (local.get $new) (i32.const 0) (local.get $old)
          (i32.const 0) (call $table.capacity (local.get $old)))))
      ;; Only the value column permits in-place edits. A pure resize moves
      ;; ownership. A detach duplicates it, including for untouched slots.
      (if (local.get $shared)
        (then (call $slots.share (struct.get $Table $values (local.get $new))
          (i32.const 0) (local.get $capacity))))
      (struct.set $Table $count (local.get $new) (struct.get $Table $count (local.get $old)))
      ${r.instrument ? "(call $table.replaced (local.get $old) (local.get $shared) (i32.gt_u (local.get $capacity) (call $table.capacity (local.get $old))))" : ""}
      (call $write (local.get $place) (local.get $copy))
      (local.get $new))

    (func $op.table_compact (param $s i32) (param $a eqref) (result eqref)
      (local $place eqref) (local $source eqref) (local $t (ref $Table)) (local $capacity i32)
      (local.set $place (call $at (local.get $a) (i32.const 0)))
      (local.set $source (call $read (local.get $place)))
      (local.set $t (call $table (local.get $source)))
      (local.set $capacity (i32.const 8))
      (loop $choose
        (if (i32.gt_u (struct.get $Table $count (local.get $t)) (call $table.limit (local.get $capacity)))
          (then
            (local.set $capacity (i32.shl (local.get $capacity) (i32.const 1)))
            (br $choose))))
      (if (i32.lt_u (local.get $capacity) (call $table.capacity (local.get $t)))
        (then (drop (call $table.resize (local.get $place) (local.get $source) (local.get $capacity)))))
      (ref.null eq))

    (func $table.release (param $slots eqref)
      (if (ref.test (ref $Vec) (local.get $slots))
        (then (array.fill $Vec (ref.cast (ref $Vec) (local.get $slots))
          (i32.const 0) (ref.null eq) (call $len (local.get $slots))))))

    (func $op.table_clear (param $s i32) (param $a eqref) (result eqref)
      (local $place eqref) (local $source eqref) (local $t (ref $Table))
      (local.set $place (call $at (local.get $a) (i32.const 0)))
      (local.set $source (call $read (local.get $place)))
      (local.set $t (call $table (local.get $source)))
      (if (i32.eqz (struct.get $Table $count (local.get $t))) (then (return (ref.null eq))))
      (if (call $shared (local.get $source))
        (then (call $write (local.get $place)
          (call $table.allocate (call $type (local.get $source))
            (struct.get $Table $keyType (local.get $t)) (struct.get $Table $valueType (local.get $t))
            (i32.const 8))))
        (else
          (array.fill $Ints (struct.get $Table $hashes (local.get $t))
            (i32.const 0) (i32.const 0) (call $table.capacity (local.get $t)))
          (call $table.release (struct.get $Table $keys (local.get $t)))
          (call $table.release (struct.get $Table $values (local.get $t)))
          (struct.set $Table $count (local.get $t) (i32.const 0))))
      (ref.null eq))

    ;; Fill the hole with each key whose probe path crosses it, including
    ;; around the last slot. Stop at the first empty slot in this cluster.
    (func $table.delete (param $t (ref null $Table)) (param $hole i32)
      (local $mask i32) (local $i i32) (local $hash i32)
      (local.set $mask (i32.sub (call $table.capacity (local.get $t)) (i32.const 1)))
      (local.set $i (local.get $hole))
      (block $done
        (loop $cluster
          (local.set $i (i32.and (i32.add (local.get $i) (i32.const 1)) (local.get $mask)))
          (br_if $done (i32.eqz (local.tee $hash (call $table.hashAt (local.get $t) (local.get $i)))))
          (if (i32.lt_u
                (i32.and (i32.sub (local.get $hole) (local.get $hash)) (local.get $mask))
                (i32.and (i32.sub (local.get $i) (local.get $hash)) (local.get $mask)))
            (then
              (call $table.move (local.get $t) (local.get $hole)
                (local.get $t) (local.get $i) (i32.const 1))
              (local.set $hole (local.get $i))))
          (br $cluster)))
      (array.set $Ints (struct.get $Table $hashes (local.get $t)) (local.get $hole) (i32.const 0))
      (call $table.clear (struct.get $Table $keys (local.get $t)) (local.get $hole))
      (call $table.clear (struct.get $Table $values (local.get $t)) (local.get $hole))
      (struct.set $Table $count (local.get $t)
        (i32.sub (struct.get $Table $count (local.get $t)) (i32.const 1))))
    ${r.instrument ? instrumentation() : ""}
  `;
}

/** Count real backing arrays at allocation, including both arrays during
 * growth. Retire only storage proven unique at the point of replacement.
 * Count references as eight bytes independent of engine pointer compression. */
function instrumentation(): string {
  return `
    (global $table.liveBytes (mut i32) (i32.const 0))

    (func $table.width (param $slots eqref) (result i32)
      (if (ref.is_null (local.get $slots)) (then (return (i32.const 0))))
      (select (i32.const 4) (i32.const 8) (ref.test (ref $Ints) (local.get $slots))))

    (func $table.bytes (param $t (ref null $Table)) (result i32)
      (i32.mul (call $table.capacity (local.get $t))
        (i32.add (i32.const 4)
          (i32.add (call $table.width (struct.get $Table $keys (local.get $t)))
                   (call $table.width (struct.get $Table $values (local.get $t)))))))

    (func $table.allocated (param $t (ref null $Table))
      (local $bytes i32)
      (local.set $bytes (call $table.bytes (local.get $t)))
      (global.set $table.allocatedBytes (i32.add (global.get $table.allocatedBytes) (local.get $bytes)))
      (global.set $table.liveBytes (i32.add (global.get $table.liveBytes) (local.get $bytes)))
      (if (i32.gt_u (global.get $table.liveBytes) (global.get $table.peakLiveBytes))
        (then (global.set $table.peakLiveBytes (global.get $table.liveBytes)))))

    (func $table.replaced (param $t (ref null $Table)) (param $shared i32) (param $grow i32)
      (global.set $table.copiedEntries
        (i32.add (global.get $table.copiedEntries) (struct.get $Table $count (local.get $t))))
      (global.set $table.growthEvents (i32.add (global.get $table.growthEvents) (local.get $grow)))
      (global.set $table.fullTableCopies (i32.add (global.get $table.fullTableCopies) (local.get $shared)))
      (if (i32.eqz (local.get $shared))
        (then (global.set $table.liveBytes
          (i32.sub (global.get $table.liveBytes) (call $table.bytes (local.get $t)))))))
  `;
}

/** The measurement API has the same counters in modules without tables. */
export function tableCounters() {
  const metrics = [
    "allocatedBytes",
    "peakLiveBytes",
    "copiedEntries",
    "growthEvents",
    "fullTableCopies",
  ];
  return `
    ${metrics
      .map(
        (name) => `
    (global $table.${name} (mut i32) (i32.const 0))
    (func (export "$metric.${name}") (result i32) (global.get $table.${name}))`,
      )
      .join("")}
  `;
}
