// Experimental compile-time specialization for required i32 records with
// at most one array of fixed-width i32 rows. No executable user text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function codecs({ flat, cart, results }) {
  const fields = cart.arrays[0].fields;
  assert.equal(fields.length, 2);
  assert.equal(results.length, 8);
  assert.equal(results.at(-1).path.join("."), "status");
  const output = results.slice(0, -1).map(({ path }) => path[1]);
  assert(output.every((k) => /^[a-zA-Z_]+$/.test(k)));
  assert(JSON.stringify(output).length + output.length * 12 < 896);
  const row = record("row", fields, 0);
  const inputs = [
    ["flat", flat],
    ["cart", cart],
  ].map(([name, plan]) =>
    record(name, plan.inputs, 1, plan.arrays[0]?.path[1]),
  );
  return [
    readFileSync(new URL("./json.wat", import.meta.url), "utf8"),
    row,
    ...inputs,
    `(func $lines (result i32) (local $count i32)
   ${need(91)}
   (if (i32.eqz (call $take (i32.const 93))) (then
    (loop $more
     (if (i32.ge_u (local.get $count) (i32.const 64)) (then (return (i32.const 0))))
     (if (i32.eqz (call $row (i32.add (i32.const 1040) (i32.mul (local.get $count) (i32.const 8)))))
         (then (return (i32.const 0))))
     (local.set $count (i32.add (local.get $count) (i32.const 1)))
     (br_if $more (call $take (i32.const 44))))
    ${need(93)}))
   (i32.store (i32.const 1032) (local.get $count))
   (i32.const 1))
 (func $decode (export "decode") (param $n i32) (param $detailed i32) (result i32)
   (if (i32.gt_u (local.get $n) (i32.const 1048576)) (then (return (i32.const 0))))
   (global.set $pos (i32.const 4096))
   (global.set $end (i32.add (global.get $pos) (local.get $n)))
   (global.set $valid (i32.const 1))
   (if (i32.eqz (if (result i32) (local.get $detailed)
     (then (call $cart (i32.const 1024))) (else (call $flat (i32.const 1024)))))
     (then (return (i32.const 0))))
   (call $skip)
   (i32.and (global.get $valid) (i32.eq (global.get $end) (global.get $pos))))
 (func $encode (export "encode") (param i32 i32 i32 i32 i32 i32 i32) (result i32)
   (global.set $pos (i32.const 128))
   ${output.map((k, i) => emit((i ? "," : "{") + JSON.stringify(k) + ":") + " (call $signed (local.get " + i + "))").join("\n")}
   (call $emit (i32.const 125))
   (i32.sub (global.get $pos) (i32.const 128)))`,
  ].join("\n");
}

function emit(text) {
  return [...text]
    .map((c) => "(call $emit (i32.const " + c.charCodeAt(0) + "))")
    .join("\n");
}
function need(c) {
  return `(if (i32.eqz (call $take (i32.const ${c}))) (then (return (i32.const 0))))`;
}

function record(name, slots, depth, array) {
  const keys = slots.map((s) => s.path[depth]);
  if (array) keys.push(array);
  assert(keys.length <= 31 && keys.every((k) => /^[A-Za-z_]+$/.test(k)));
  const choices = keys.map((k, i) => {
    const bytes = Buffer.from(JSON.stringify(k));
    const checks = [...bytes]
      .map(
        (b, j) =>
          `(i32.eq (i32.load8_u offset=${j} (global.get $pos)) (i32.const ${b}))`,
      )
      .reduce((a, b) => `(i32.and ${a} ${b})`);
    const bit = 1 << i;
    const read =
      k === array
        ? "(if (i32.eqz (call $lines)) (then (return (i32.const 0))))"
        : `(i32.store offset=${i * 4} (local.get $base) (call $integer))`;
    return `(if (i32.le_u (i32.add (global.get $pos) (i32.const ${bytes.length})) (global.get $end)) (then
 (if ${checks} (then
 (if (i32.and (local.get $seen) (i32.const ${bit})) (then (return (i32.const 0))))
 (local.set $seen (i32.or (local.get $seen) (i32.const ${bit})))
 (global.set $pos (i32.add (global.get $pos) (i32.const ${bytes.length})))
 ${need(58)}
 ${read}
 (br $matched)))))`;
  });
  return `(func $${name} (param $base i32) (result i32) (local $seen i32)
 ${need(123)}
 (loop $field
 (call $skip)
 (block $matched
 ${choices.join("\n")}
 (return (i32.const 0)))
 (br_if $field (call $take (i32.const 44))))
 ${need(125)}
 (i32.eq (local.get $seen) (i32.const ${2 ** keys.length - 1})))`;
}
