import { createServer } from "node:http";

export function serve() {
  const catalog = Array.from({ length: 512 }, (_, id) => ({
    id,
    price: 100 + ((id * 137) % 4900),
    stock: 2 + ((id * 13) % 23),
  }));
  const server = createServer((req, res) => {
    const route = /^\/api\/(products|quotes)\/(-?\d+)(?:\?(.*))?$/.exec(
      req.url,
    );
    if (req.method !== "GET" || !route) return send(res, 404, {});
    const id = Number(route[2]);
    if (route[1] === "products") {
      const product = catalog[id];
      return product
        ? send(res, 200, product)
        : send(res, 404, { id, price: 0, stock: 0 });
    }
    const query = new URLSearchParams(route[3]);
    const zone = query.get("zone");
    const member = query.get("member");
    if (
      id < 0 ||
      id > 99999 ||
      !/^[0-4]$/.test(zone) ||
      (member !== "true" && member !== "false")
    ) {
      return send(res, 422, {
        items: 0,
        subtotal: 0,
        discount: 0,
        tax: 0,
        shipping: 0,
        total: 0,
      });
    }
    send(
      res,
      200,
      quote(catalog, { id, zone: Number(zone), member: member === "true" }),
    );
  });
  server.listen(0, "127.0.0.1", () =>
    console.log("READY", server.address().port),
  );
}

function quote(catalog, { id, zone, member }) {
  let items = 0;
  let subtotal = 0;
  for (let line = 0; line < 12; line++) {
    const product = catalog[(id * 31 + line * 47) % catalog.length];
    const requested = 1 + ((id + line * 3) % 8);
    const quantity = Math.min(requested, product.stock);
    items += quantity;
    subtotal += quantity * product.price;
  }
  const discount = member ? Math.trunc(subtotal / 10) : 0;
  const tax = Math.trunc(((subtotal - discount) * (5 + zone)) / 100);
  const shipping = subtotal >= 100000 ? 0 : 300 + zone * 100;
  const total = subtotal - discount + tax + shipping;
  return { items, subtotal, discount, tax, shipping, total };
}

function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}
