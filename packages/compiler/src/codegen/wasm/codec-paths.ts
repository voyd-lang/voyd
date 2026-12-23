import type { Names } from "./contract.js";

// One cursor per active container. Delay quoting names and formatting
// indices until an error occurs. A long map key containing an array should
// never require copying that entire key once for every successful element.
export function codecPaths(r: Names, fields: boolean): string {
  return `
    (type $CodecPath (struct
      (field $parent (ref null $CodecPath))
      (field $key (mut eqref))
      (field $index (mut i32))))

    (func $codec.path (param $path (ref null $CodecPath)) (result eqref)
      (local $parent eqref) (local $key eqref)
      (if (ref.is_null (local.get $path))
        (then (return (call $literal (i32.const ${r.id("$")})))))
      (local.set $parent (call $codec.path (struct.get $CodecPath $parent (local.get $path))))
      ${
        fields
          ? `
      (local.set $key (struct.get $CodecPath $key (local.get $path)))
      (if (i32.eqz (ref.is_null (local.get $key)))
        (then (return_call $fieldPath (local.get $parent) (local.get $key))))`
          : ""
      }
      (call $indexPath (local.get $parent) (struct.get $CodecPath $index (local.get $path))))

    ${fields ? fieldPaths(r) : ""}
    (func $codec.brackets (param $p eqref) (param $text eqref) (result eqref)
      (call $concat (call $concat (local.get $p) (call $literal (i32.const ${r.id("[")})))
        (call $concat (local.get $text) (call $literal (i32.const ${r.id("]")})))))

    (func $indexPath (param $p eqref) (param $i i32) (result eqref)
      (call $codec.brackets (local.get $p) (call $formatInt (i64.extend_i32_u (local.get $i)))))
  `;
}

/** Match the SDK's field paths for arbitrary input keys. Letter and number
 * ranges are computed once when a codec is first emitted. Programs using
 * only ASCII keys never instantiate the WasmGC range array. */
function fieldPaths(r: Names): string {
  const table = (unicode ??= identifierRanges());
  return `
    (data $codec.ranges "${table.bytes}")
    (global $codec.classes (mut (ref null $Ints)) (ref.null $Ints))
    (func $codec.class (param $n i32) (result i32)
      (local $start i32) (local $end i32) (local $mid i32)
      (if (ref.is_null (global.get $codec.classes))
        (then
          (global.set $codec.classes
            (array.new_data $Ints $codec.ranges (i32.const 0) (i32.const ${table.count})))
          (data.drop $codec.ranges)))
      (local.set $end (i32.const ${table.count}))
      (loop $search
        (local.set $mid (i32.shr_u (i32.add (local.get $start) (local.get $end)) (i32.const 1)))
        (if (i32.gt_u
              (i32.shr_u (array.get $Ints (global.get $codec.classes) (local.get $mid)) (i32.const 2))
              (local.get $n))
          (then (local.set $end (local.get $mid)))
          (else (local.set $start (local.get $mid))))
        (br_if $search (i32.lt_u (i32.add (local.get $start) (i32.const 1)) (local.get $end))))
      (i32.and (array.get $Ints (global.get $codec.classes) (local.get $start)) (i32.const 3)))

    ;; String values are already validated UTF-8.
    (func $codec.identifier (param $key eqref) (result i32)
      (local $i i32) (local $first i32) (local $n i32) (local $extra i32) (local $class i32)
      (if (i32.eqz (call $byteLen (local.get $key))) (then (return (i32.const 0))))
      (loop $next
        (local.set $first (i32.eqz (local.get $i)))
        (local.set $n (call $byte (local.get $key) (local.get $i)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (if (i32.lt_u (local.get $n) (i32.const 128))
          (then
            (if (i32.eqz (i32.or
                (i32.eq (local.get $n) (i32.const 95))
                (i32.or
                  (i32.lt_u (i32.sub (i32.or (local.get $n) (i32.const 32)) (i32.const 97)) (i32.const 26))
                  (i32.and (i32.eqz (local.get $first))
                    (i32.lt_u (i32.sub (local.get $n) (i32.const 48)) (i32.const 10))))))
              (then (return (i32.const 0)))))
          (else
            (local.set $extra (i32.add (i32.const 1)
              (i32.add (i32.ge_u (local.get $n) (i32.const 224))
                (i32.ge_u (local.get $n) (i32.const 240)))))
            (local.set $n (i32.and (local.get $n) (i32.shr_u (i32.const 63) (local.get $extra))))
            (loop $more
              (local.set $n (i32.or (i32.shl (local.get $n) (i32.const 6))
                (i32.and (call $byte (local.get $key) (local.get $i)) (i32.const 63))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br_if $more (local.tee $extra (i32.sub (local.get $extra) (i32.const 1)))))
            (local.set $class (call $codec.class (local.get $n)))
            (if (i32.le_u (local.get $class) (local.get $first))
              (then (return (i32.const 0))))))
        (br_if $next (i32.lt_u (local.get $i) (call $byteLen (local.get $key)))))
      (i32.const 1))

    (func $fieldPath (param $p eqref) (param $key eqref) (result eqref)
      (if (result eqref) (call $codec.identifier (local.get $key))
        (then (call $concat (local.get $p)
          (call $concat (call $literal (i32.const ${r.id(".")})) (local.get $key))))
        (else (call $codec.brackets (local.get $p) (call $quote (local.get $key))))))
  `;
}

let unicode: ReturnType<typeof identifierRanges> | undefined;

function identifierRanges() {
  const entries = [0];
  const letter = /\p{L}/u;
  const number = /\p{N}/u;
  let previous = 0;
  for (let i = 128; i < 0x110000; i++) {
    const char = String.fromCodePoint(i);
    const kind = letter.test(char) ? 2 : number.test(char) ? 1 : 0;
    if (kind === previous) continue;
    previous = kind;
    entries.push((i << 2) | kind);
  }
  const data = new DataView(new ArrayBuffer(entries.length * 4));
  entries.forEach((n, i) => data.setUint32(i * 4, n, true));
  const bytes = Array.from(
    new Uint8Array(data.buffer),
    (b) => "\\" + b.toString(16).padStart(2, "0"),
  ).join("");
  return { count: entries.length, bytes };
}
