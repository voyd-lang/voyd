// The client owns the workload and oracle. No pricing or service implementation
// is imported here. Every 20 requests have the same mix, even in quick mode.
const paths = [
  "local",
  "effect",
  "file",
  "upstream",
  "json",
  "cart",
  "checkout",
];
export const workloads = [...paths, "mixed", "sync"];
const mix = [
  "local",
  "effect",
  "json",
  "cart",
  "checkout",
  "file",
  "local",
  "upstream",
  "effect",
  "cart",
  "local",
  "checkout",
  "json",
  "local",
  "upstream",
  "file",
  "cart",
  "effect",
  "checkout",
  "local",
];
const source = {
  effect: "memory",
  file: "file",
  upstream: "remote",
  checkout: "remote",
};
// Replace I/O while keeping the same GET/POST split and cart payloads.
const synchronous = { file: "effect", upstream: "effect", checkout: "cart" };

// Start from an absolute request index so worker boundaries cannot change
// the corpus. Each shuffled block keeps exactly the original route shares.
export function routeSelector(workload, seed) {
  if (workload !== "mixed" && workload !== "sync") return () => workload;
  let previous;
  let routes = mix;
  return (i) => {
    const block = Math.floor(i / mix.length);
    if (seed !== undefined && block !== previous) {
      previous = block;
      routes = mix.slice();
      let state = seed ^ Math.imul(block + 1, 0x9e3779b9);
      for (let j = routes.length - 1; j > 0; j--) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const k = Math.floor((state / 2 ** 32) * (j + 1));
        [routes[j], routes[k]] = [routes[k], routes[j]];
      }
    }
    const route = routes[i % routes.length];
    return workload === "sync" ? (synchronous[route] ?? route) : route;
  };
}

export function scenario(workload, i, jsonFormat) {
  const route =
    workload === "mixed" || workload === "sync"
      ? routeSelector(workload)(i)
      : workload;
  const customer = (i * 7919) % 4096;
  const zone = Math.floor(i / 20) % 5;
  // Vary the posted lines independently of the customer. Identical on the
  // two detailed POST endpoints, including the below-stock and capped lines.
  return order(route, { customer, zone, seed: 1 + (i % 23) }, jsonFormat);
}

export function preflight(workload, jsonFormat) {
  const routes =
    workload === "mixed"
      ? paths
      : workload === "sync"
        ? paths.filter((route) => !synchronous[route])
        : [workload];
  const checks = [];
  for (const route of routes) {
    const sample = (customer, zone, lines) =>
      order(route, { customer, zone, lines }, jsonFormat);
    checks.push(sample(0, 0), sample(4095, 4), sample(4096, 0), sample(2, 5));
    if (!isPost(route)) continue;
    const path = "/" + route;
    checks.push(
      {
        path,
        payload: "{",
        status: 400,
        body: { error: "Invalid JSON at $.body" },
      },
      {
        path,
        payload: "{}",
        contentType: "text/plain",
        status: 415,
        body: { error: "Expected a JSON request body" },
      },
    );
    if (route !== "json") {
      checks.push(
        sample(0, 1, []),
        sample(4, 0, [{ sku: 512, quantity: 2 }]),
        sample(5, 1, [{ sku: 0, quantity: 0 }]),
        sample(6, 0, [{ sku: 511, quantity: 99 }]),
      );
    }
  }
  return checks;
}

export function expectedReads(workload, count, seed) {
  const reads = { memory: 0, file: 0, remote: 0 };
  for (const { lookup } of preflight(workload)) if (lookup) reads[lookup]++;
  const routeAt = routeSelector(workload, seed);
  for (let i = 0; i < count; i++) {
    const lookup = source[routeAt(i)];
    if (lookup) reads[lookup]++;
  }
  return reads;
}

const isPost = (route) =>
  route === "json" || route === "cart" || route === "checkout";

// Change the wire spelling in the client preparation phase. Both applications
// receive identical bytes and the independent price calculation stays fixed.
function payload({ customer, zone, lines }, format) {
  if (format === "reordered") {
    const reversed = lines?.map(({ sku, quantity }) => ({ quantity, sku }));
    return JSON.stringify({ lines: reversed, zone, customer });
  }
  return JSON.stringify(
    { customer, zone, lines },
    null,
    format === "pretty" ? 2 : undefined,
  );
}

function order(
  route,
  { customer, zone, seed = 0, lines: overrides },
  jsonFormat,
) {
  const detailed = route === "cart" || route === "checkout";
  const salt = detailed ? seed : 0;
  const lines =
    overrides ??
    Array.from({ length: 12 }, (_, line) => ({
      sku: (31 * customer + 47 * line + salt * 11) % 512,
      quantity: 1 + ((customer + 3 * line + salt) % 8),
    }));
  const request = isPost(route)
    ? {
        path: "/" + route,
        payload: payload(
          { customer, zone, lines: detailed ? lines : undefined },
          jsonFormat,
        ),
      }
    : { path: `/${route}/${customer}?zone=${zone}` };
  const failed = {
    status: 422,
    body: {
      customer: 0,
      items: 0,
      subtotal: 0,
      discount: 0,
      tax: 0,
      shipping: 0,
      total: 0,
    },
  };
  if (customer > 4095 || zone > 4) return { ...request, ...failed };
  const lookup = source[route];
  if (
    !lines.length ||
    lines.some((line) => line.sku >= 512 || line.quantity < 1)
  )
    return { ...request, lookup, ...failed };
  const basket = lines.map(({ sku, quantity }) => {
    const count = Math.min(quantity, 2 + ((13 * sku) % 23));
    return { count, cost: count * (100 + ((137 * sku) % 4900)) };
  });
  const items = basket.reduce((n, p) => n + p.count, 0);
  const subtotal = basket.reduce((n, p) => n + p.cost, 0);
  const discount = Math.floor((subtotal * ((7 * customer + 3) % 13)) / 100);
  const net = subtotal - discount;
  const tax = Math.floor((net * (zone + 5)) / 100);
  const shipping = subtotal < 100000 ? 100 * (zone + 3) : 0;
  return {
    ...request,
    lookup,
    status: 200,
    body: {
      customer,
      items,
      subtotal,
      discount,
      tax,
      shipping,
      total: net + tax + shipping,
    },
  };
}
