import { createServer } from "node:http";

const catalog = Array.from({ length: 512 }, (_, id) => ({
  price: 100 + ((id * 137) % 4900),
  stock: 2 + ((id * 13) % 23),
}));

// A conventional Node handler. Only the file and upstream lookups need
// promises on the GET path. POST reads the entire body before pricing it.
export function serve(customers) {
  return createServer((req, res) => {
    const fail = (error) => {
      console.error(error);
      res.destroy();
    };
    if (req.method === "POST") {
      readOrder(req, res, customers).catch(fail);
      return;
    }
    const match =
      /^\/(local|effect|file|upstream)\/(-?\d+)\?zone=(-?\d+)$/.exec(req.url);
    if (!match || req.method !== "GET")
      return send(res, 400, { error: "Bad request" });
    const [, route] = match;
    const customer = Number(match[2]);
    const zone = Number(match[3]);
    if (!valid(customer, zone)) return invalid(res);
    if (route === "local")
      return price(res, customer, zone, localRate(customer));
    if (route === "effect")
      return price(res, customer, zone, customers.memory(customer));
    const pending =
      route === "file" ? customers.file(customer) : customers.remote(customer);
    pending.then((rate) => price(res, customer, zone, rate)).catch(fail);
  });
}

async function readOrder(req, res, customers) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    return send(res, 415, { error: "Expected a JSON request body" });
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1048576)
      return send(res, 413, {
        error: "Request body exceeds the configured limit",
      });
    parts.push(chunk);
  }
  let order;
  try {
    order = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(parts, size),
      ),
    );
  } catch {
    return send(res, 400, { error: "Invalid JSON at $.body" });
  }
  const detailed = req.url !== "/json";
  if (!validBody(order, detailed))
    return send(res, 400, { error: "Invalid order" });
  const { customer, zone, lines } = order;
  if (!valid(customer, zone)) return invalid(res);
  const rate =
    req.url === "/checkout"
      ? await customers.remote(customer)
      : localRate(customer);
  price(res, customer, zone, rate, lines);
}

function validBody(body, detailed) {
  if (!body || !i32(body.customer) || !i32(body.zone)) return false;
  if (!detailed) return Object.keys(body).length === 2;
  return (
    Object.keys(body).length === 3 &&
    Array.isArray(body.lines) &&
    body.lines.every(
      (line) =>
        line &&
        i32(line.sku) &&
        i32(line.quantity) &&
        Object.keys(line).length === 2,
    )
  );
}

const i32 = (value) => Number.isInteger(value) && (value | 0) === value;
const valid = (customer, zone) =>
  customer >= 0 && customer < 4096 && zone >= 0 && zone <= 4;
const localRate = (id) => (id * 7 + 3) % 13;

function price(res, customer, zone, rate, lines) {
  let items = 0,
    subtotal = 0;
  if (lines) {
    if (!lines.length || lines.length > 64) return invalid(res);
    for (const { sku, quantity } of lines) {
      const product = catalog[sku];
      if (!product || quantity < 1 || quantity > 99) return invalid(res);
      const count = Math.min(quantity, product.stock);
      items += count;
      subtotal += count * product.price;
    }
  } else {
    for (let line = 0; line < 12; line++) {
      const product = catalog[(customer * 31 + line * 47) % catalog.length];
      const count = Math.min(1 + ((customer + line * 3) % 8), product.stock);
      items += count;
      subtotal += count * product.price;
    }
  }
  const discount = Math.trunc((subtotal * rate) / 100);
  const tax = Math.trunc(((subtotal - discount) * (5 + zone)) / 100);
  const shipping = subtotal >= 100000 ? 0 : 300 + zone * 100;
  const total = subtotal - discount + tax + shipping;
  send(res, 200, { customer, items, subtotal, discount, tax, shipping, total });
}

function invalid(res) {
  send(res, 422, {
    customer: 0,
    items: 0,
    subtotal: 0,
    discount: 0,
    tax: 0,
    shipping: 0,
    total: 0,
  });
}

function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "X-Content-Type-Options": "nosniff",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}
