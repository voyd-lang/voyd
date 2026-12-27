// Probe the built SDK in an isolated process. Capture the same handler and
// immutable catalog that the real server registers during web_serve.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runManaged } from "@voyd-lang/sdk/js-host";
import { createSdk } from "@voyd-lang/sdk";
import { Router } from "../../../packages/sdk/dist/web/router.js";
import { prepareRequest } from "../../../packages/sdk/dist/web/decoder.js";
import { prepareResponse } from "../../../packages/sdk/dist/web/response.js";
import { routePattern } from "../../../packages/sdk/dist/web/path.js";

export async function withRoutes(
  run,
  { optimize = true, packed = false } = {},
) {
  const entryPath = new URL("../voyd/server.voyd", import.meta.url);
  const source = readFileSync(entryPath, "utf8");
  const program = await createSdk().compile({
    source: packed ? compact(source) : source,
    optimize,
  });
  assert(program.success, JSON.stringify(program.diagnostics));
  const router = new Router({ maxBodyBytes: 1024 * 1024 });
  const web = router.primitives();
  const routes = {};
  const started = runManaged({
    wasm: program.wasm,
    entryName: "main",
    primitives: {
      ...web,
      web_get(ctx, site, args) {
        const [path, fn] = args;
        const signature = ctx.artifact.functions[fn.target];
        assert(!signature.suspending && signature.effects.length === 0);
        const [type, shape] = site.types;
        const { api, stats } = router;
        const request = prepareRequest({
          ctx,
          type,
          pathNames: routePattern(path).names,
          api,
          stats,
          method: "GET",
        });
        const response = prepareResponse({ ctx, shape, api, client: false });
        routes[path.split("/")[2]] = {
          ctx,
          fn,
          signature,
          type,
          shape,
          request,
          response,
        };
        return web.web_get(ctx, site, args);
      },
      async web_serve(ctx, site, [_port, register]) {
        await router.register(ctx, register);
        await run({ routes, ctx, router });
      },
    },
  });
  await started.outcome;
}

export function compact(source) {
  // Encode the immutable numeric catalog in one lane. Stock is 2..24
  // and prices are below 5000, so this is exact for every entry.
  const from = source.indexOf("    let product = products.get(sku)");
  const to = source.indexOf("  let discount", from);
  assert(from > 0 && to > from);
  return (
    source.slice(0, from) +
    `    let value = products.get(sku) ?? panic("invalid catalog")
    let stock = value % 32
    let want = 1 + (id + line * 3) % 8
    let quantity = if want < stock then: want else: stock
    items += quantity
    subtotal += quantity * (value / 32)
` +
    source.slice(to)
  )
    .replace(
      "fn quote(products: Array<Product>",
      "fn quote(products: Array<i32>",
    )
    .replace(
      "  let products = catalog()",
      "  let products = catalog()\n  let prices = products.map((p) => p.price * 32 + p.stock)",
    )
    .replace("quote(products, req)", "quote(prices, req)");
}
