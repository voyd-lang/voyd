// Matched transport experiment. The exact same Node listener, query
// validation, JSON encoder and headers surround either pricing engine.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { benchmarkSdk } from "../runner/compiler.mjs";

const target = process.argv[2].replace(/-selfhost$/, "");
const specialized = target.endsWith("-fast");
const variant = target.replace(/-fast$/, "");
assert(["objects", "integers", "scalar", "scalar-packed"].includes(variant));
const app = variant.startsWith("scalar")
  ? await voyd(variant === "scalar-packed")
  : javascript(variant === "integers");
const route = /^\/api\/(products|quotes)\/(-?\d+)(?:\?(.*))?$/;
const known =
  /^\/api\/(?:products\/(0|[1-9]\d{0,5})|quotes\/(0|[1-9]\d{0,5})\?zone=(\d)&member=(true|false))$/;
const server = createServer(specialized ? fast : generic);
server.listen(0, "127.0.0.1", () =>
  console.log("READY", server.address().port),
);

function fast(req, res) {
  const match = known.exec(req.url);
  if (req.method !== "GET" || !match) return generic(req, res);
  if (match[1] !== undefined) return send(res, app.lookup(Number(match[1])));
  send(res, app.quote(Number(match[2]), Number(match[3]), match[4] === "true"));
}

function generic(req, res) {
  const match = route.exec(req.url);
  if (req.method !== "GET" || !match)
    return send(res, { status: 404, value: {} });
  const id = Number(match[2]);
  if (!Number.isInteger(id) || id < -2147483648 || id > 2147483647)
    return send(res, { status: 400, value: {} });
  if (match[1] === "products") return send(res, app.lookup(id));
  const query = new URLSearchParams(match[3]);
  const zone = query.get("zone"),
    member = query.get("member");
  if (!/^[0-9]$/.test(zone) || (member !== "true" && member !== "false"))
    return send(res, { status: 400, value: {} });
  send(res, app.quote(id, Number(zone), member === "true"));
}

function send(response, { status, value }) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

function javascript(packed) {
  const products = Array.from({ length: 512 }, (_, id) => ({
    id,
    price: 100 + ((id * 137) % 4900),
    stock: 2 + ((id * 13) % 23),
  }));
  const prices = packed
    ? Int32Array.from(products, (p) => p.price * 32 + p.stock)
    : products;
  function lookup(id) {
    const value = products[id];
    return value
      ? { status: 200, value }
      : { status: 404, value: { id, price: 0, stock: 0 } };
  }
  function quote(id, zone, member) {
    if (id < 0 || id > 99999 || zone > 4)
      return {
        status: 422,
        value: {
          items: 0,
          subtotal: 0,
          discount: 0,
          tax: 0,
          shipping: 0,
          total: 0,
        },
      };
    let items = 0,
      subtotal = 0;
    for (let line = 0; line < 12; line++) {
      const entry = prices[(id * 31 + line * 47) % prices.length];
      const stock = packed ? entry % 32 : entry.stock;
      const price = packed ? Math.trunc(entry / 32) : entry.price;
      const count = Math.min(stock, 1 + ((id + line * 3) % 8));
      items += count;
      subtotal += count * price;
    }
    const discount = member ? Math.trunc(subtotal / 10) : 0;
    const tax = Math.trunc(((subtotal - discount) * (5 + zone)) / 100);
    const shipping = subtotal >= 100000 ? 0 : 300 + zone * 100;
    const total = subtotal - discount + tax + shipping;
    return {
      status: 200,
      value: { items, subtotal, discount, tax, shipping, total },
    };
  }
  return { lookup, quote };
}

async function voyd(packed) {
  const compiler = process.argv[2].endsWith("-selfhost")
    ? "voyd-selfhost"
    : "voyd";
  const sdk = await benchmarkSdk(compiler);
  const { compact } = await import("./fixture.mjs");
  const original = readFileSync(
    new URL("../voyd/server.voyd", import.meta.url),
    "utf8",
  );
  // Model a compiler-generated route thunk by exposing the original function
  // bodies with scalar parameters. No pricing work moves into the JS adapter.
  const program = packed ? compact(original) : original;
  const source =
    program
      .split("pub fn main()")[0]
      .replace("fn catalog()", "pub fn catalog()")
      .replace("fn lookup(", "pub fn lookup(")
      .replace("fn quote(", "pub fn quote(")
      .replace("req: Cart", "id: i32, zone: i32, member: bool")
      .replace("  let id = req.params.id\n  let zone = req.query.zone\n", "")
      .replace("req.query.member", "member") +
    (packed
      ? "\npub fn prices(products: Array<Product>) -> Array<i32>\n  products.map((p) => p.price * 32 + p.stock)\n"
      : "");
  const result = await sdk.compile({ source, optimize: true });
  assert(result.success, JSON.stringify(result.diagnostics));
  const w = new WebAssembly.Instance(new WebAssembly.Module(result.wasm))
    .exports;
  const catalog = w.catalog();
  const prices = packed ? w.prices(catalog) : catalog;
  function read(wrapper, quote) {
    const fields = w.$values(wrapper);
    const status = w["$unbox.i32"](w.$at(fields, 1));
    const data = w.$values(w.$at(fields, 0));
    const get = (i) => w["$unbox.i32"](w.$at(data, i));
    const value = quote
      ? {
          items: get(0),
          subtotal: get(1),
          discount: get(2),
          tax: get(3),
          shipping: get(4),
          total: get(5),
        }
      : { id: get(0), price: get(1), stock: get(2) };
    return { status, value };
  }
  return {
    lookup: (id) => read(w.lookup(catalog, id), false),
    quote: (id, zone, member) => read(w.quote(prices, id, zone, +member), true),
  };
}
