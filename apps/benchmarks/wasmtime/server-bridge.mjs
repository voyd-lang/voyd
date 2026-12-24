import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { requestPlan } from "@voyd-lang/lib/scalar-entry.js";
import { codecs } from "./codecs.mjs";

const paths = [
  "/local/:id",
  "/effect/:id",
  "/file/:id",
  "/upstream/:id",
  "/json",
  "/cart",
  "/checkout",
];
const text = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const lanes = "i32 ".repeat(8);

// Build an adapter specific to the benchmark contract. Only the fixture's
// deterministic registration is executed here. Each runtime runs its own
// registration again to obtain captures from the correct instance.
export function serverBridge(module) {
  const abi = JSON.parse(
    Buffer.from(WebAssembly.Module.customSections(module, "voyd.2")[0]),
  );
  const { routes, serveSite } = registration(module, abi);
  const [
    {
      plan: { results },
    },
  ] = routes;
  const imports = routes.map(({ entry, plan }, i) => {
    assert.deepEqual(plan.results, results);
    assert(
      [
        ...plan.inputs,
        ...plan.results,
        ...plan.arrays.flatMap((a) => a.fields),
      ].every((s) => s.type === "i32"),
    );
    assert.deepEqual(
      plan.inputs.map((s) => s.path.join(".")),
      i < 4 ? ["params.id", "query.zone"] : ["body.customer", "body.zone"],
    );
    assert.equal(plan.arrays.length, Number(i >= 5));
    if (i >= 5) {
      assert.deepEqual(
        plan.arrays[0].fields.map((s) => s.path.join(".")),
        ["sku", "quantity"],
      );
      assert.deepEqual(plan.arrays[0].path, ["body", "lines"]);
      assert.deepEqual(entry.writers, routes[5].entry.writers);
    }
    if (entry.start) assert.equal(entry.project, routes[1].entry.project);
    return `(import "voyd" "${entry.start ?? entry.scalar}" (func $call${i}
 (param eqref i32 i32 ${i >= 5 ? "eqref" : ""}) (result ${entry.start ? "eqref" : lanes})))`;
  });
  assert.deepEqual(
    results.map((s) => s.path.join(".")),
    [
      "value.customer",
      "value.items",
      "value.subtotal",
      "value.discount",
      "value.tax",
      "value.shipping",
      "value.total",
      "status",
    ],
  );
  return `(module
 ${text("host.wat")}
 ${imports.join("\n")}
 (import "voyd" "${routes[1].entry.project}" (func $project (param eqref) (result ${lanes})))
 (import "voyd" "${routes[5].entry.writers[0]}" (func $writer (param eqref i32 i32 i32)))
 ${codecs({ flat: routes[4].plan, cart: routes[5].plan, results })}
 ${text("transfer.wat")}
 ${routes.map((_, i) => "(global $env" + i + " (mut eqref) (ref.null eq))").join("\n")}
 (func (export "init") (param i32) (local $s eqref) (local $fn eqref)
 (global.set $json (local.get 0))
 (local.set $s (call $main))
 (table.set $pending (i32.const 0) (local.get $s))
 (if (i32.ne (call $site (local.get $s)) (i32.const ${serveSite})) (then unreachable))
 (local.set $fn (call $arg (local.get $s) (i32.const 1)))
 (local.set $s (call $apply (call $target (local.get $fn)) (call $captures (local.get $fn))))
 ${routes
   .map(
     ({ site, target }, i) => `
 (if (i32.ne (call $site (local.get $s)) (i32.const ${site})) (then unreachable))
 (local.set $fn (call $arg (local.get $s) (i32.const 1)))
 (if (i32.ne (call $target (local.get $fn)) (i32.const ${target})) (then unreachable))
 (global.set $env${i} (call $captures (local.get $fn)))
 (local.set $s (call $resume (local.get $s) (ref.null eq)))`,
   )
   .join("\n")}
 (if (call $status (local.get $s)) (then unreachable)))
 ${operations(abi)}
 (func (export "start") (param $slot i32) (param $route i32)
  (param $a i32) (param $b i32) (param $n i32) (result i32)
  ;; -1 = raw JSON. -2 = host-provided vector. Otherwise n packed rows.
  (if (i32.eq (local.get $n) (i32.const -1)) (then
   (if (i32.eqz (call $decode (local.get $a) (i32.ge_u (local.get $route) (i32.const 5))))
     (then (return (i32.const 0))))
   (local.set $a (i32.load (i32.const 1024)))
   (local.set $b (i32.load (i32.const 1028)))
   (local.set $n (i32.load (i32.const 1032)))))
  ${routes.map(call).join("\n")}
  unreachable)
 )`;
}

function call({ entry }, i) {
  const array =
    i < 5
      ? ""
      : `(if (result eqref) (i32.eq (local.get $n) (i32.const -2))
 (then (call $consume)) (else (call $materialize (local.get $n))))`;
  const invoke = `(call $call${i} (global.get $env${i}) (local.get $a) (local.get $b) ${array})`;
  return `(if (i32.eq (local.get $route) (i32.const ${i}))
 (then (return (${entry.start ? "call $drive (local.get $slot)" : "call $save"} ${invoke}))))`;
}

function operations(abi) {
  const grants = [
    "bench.customer.memory",
    "bench.customer.file",
    "bench.customer.remote",
  ];
  return `(func $operation (param i32) (result i32)
 ${abi.sites
   .map((site, i) => {
     if (site.op !== "perform") return "";
     const id = grants.indexOf(site.operation.id);
     assert(id >= 0);
     assert.deepEqual(site.inputs, ["i32"]);
     assert.equal(site.type, "i32");
     return `(if (i32.eq (local.get 0) (i32.const ${i})) (then (return (i32.const ${-1 - id}))))`;
   })
   .join("\n")}
 unreachable)`;
}

function registration(module, abi) {
  const w = new WebAssembly.Instance(module).exports;
  const s = w.main(),
    serveSite = w.$site(s);
  assert.equal(abi.sites[serveSite].op, "web_serve");
  const register = w.$at(w.$args(s), 1);
  let handle = w.$apply(w.$target(register), w.$captures(register));
  const routes = paths.map((path, i) => {
    const site = w.$site(handle);
    assert.equal(abi.sites[site].op, i < 4 ? "web_get" : "web_post");
    const args = w.$args(handle);
    const name = w.$at(args, 0);
    assert.equal(
      Buffer.from(
        Array.from({ length: w.$byteLen(name) }, (_, j) => w.$byte(name, j)),
      ).toString(),
      path,
    );
    const target = w.$target(w.$at(args, 1));
    const fn = abi.functions[abi.strings[target]];
    const entry = fn.request ?? fn.callback;
    assert.equal(entry.version, 1);
    const plan = requestPlan(abi.types, fn, entry.captures);
    handle = w.$resume(handle, null);
    return { target, site, plan, entry };
  });
  assert.equal(w.$status(handle), 0);
  w.$cancel(s);
  return { routes, serveSite };
}
