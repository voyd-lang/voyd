// Isolate stages of the real handlers. No sockets, listener or client.
import assert from "node:assert/strict";
import { getHeapStatistics } from "node:v8";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RequestLifetime } from "@voyd-lang/js-host";
import { encodeJson, toHost } from "@voyd-lang/js-host/data.js";
import { Bridge } from "../../../packages/js-host/dist/runtime/bridge.js";
import {
  parseTarget,
  routePattern,
} from "../../../packages/sdk/dist/web/path.js";
import { root } from "../runner/build.mjs";
import { median } from "../runner/stats.mjs";
import { specialize } from "./codec.mjs";
import { withRoutes } from "./fixture.mjs";

const out = join(root, "out/profile");
mkdirSync(out, { recursive: true });
const results = {};
for (const mode of ["optimized", "unoptimized", "packed"]) {
  await withRoutes(
    async ({ router, routes }) => {
      for (const name of ["products", "quotes"]) {
        if (mode === "packed" && name === "products") continue;
        const report = await measure({
          router,
          route: routes[name],
          name,
          mode,
        });
        results[mode + "-" + name] = report;
        console.log(mode, name, report.calls);
        console.table(
          Object.fromEntries(
            Object.entries(report.samples).map(([stage, samples]) => [
              stage,
              {
                us: median(samples.map((row) => row.threadUs)).toFixed(3),
                bytes: Math.round(median(samples.map((row) => row.bytes))),
              },
            ]),
          ),
        );
      }
    },
    { optimize: mode !== "unoptimized", packed: mode === "packed" },
  );
}
writeFileSync(join(out, "micro.json"), JSON.stringify(results, null, 2) + "\n");

async function measure({ router, route, name, mode }) {
  const { ctx, fn, signature, request, shape, response } = route;
  const { bridge, exports: w } = ctx.machine;
  const quotes = name === "quotes";
  const codec = await specialize(route, quotes);
  const scalar = ctx.prepareCallback?.(fn)?.scalar;
  assert.equal(!!scalar, mode !== "unoptimized");
  const target = bridge.token(fn.target);
  const pattern = routePattern("/api/" + name + "/:id");
  const rows = [];
  for (let i = 0; i < 256; i++) {
    const id = quotes ? (7919 * i) % 100000 : (137 * i) % 512;
    const zone = i % 5,
      member = i % 2 === 0;
    const url =
      "/api/" +
      name +
      "/" +
      id +
      (quotes ? "?zone=" + zone + "&member=" + member : "");
    const req = { method: "GET", url };
    const { segments, query } = parseTarget(url);
    const input = { request: req, params: pattern.match(segments), query };
    const args = await request.decode(ctx, input);
    const values = [...fn.captures, ...args];
    const packed = bridge.args(values, signature.params);
    const raw = w.$apply(target, packed);
    const result = bridge.unpack(raw);
    const host = toHost(ctx, shape, result);
    const reply = await response.encode(ctx, result);
    const signal = new AbortController().signal;
    assert.deepEqual(
      await router.respond(req, new RequestLifetime(signal)),
      reply,
    );
    const lanes = scalar?.inputs.map(({ path }) =>
      Number(path.reduce((item, key) => item[key], args[0])),
    );
    if (scalar) {
      const expected = scalar.results.map(({ path }) =>
        Number(path.reduce((item, key) => item[key], host)),
      );
      assert.deepEqual(scalar.invoke(lanes), expected);
      assert.deepEqual(router.tryRespondSync(req, signal), reply);
    }
    assert.deepEqual(
      JSON.parse(reply.body),
      codec.invoke(id, zone, member).value,
    );
    assert.equal(JSON.stringify(host.value), reply.body);
    rows.push({
      req,
      input,
      args,
      values,
      packed,
      lanes,
      raw,
      result,
      host,
      signal,
      id,
      zone,
      member,
    });
  }

  const sync = {
    harness: (r) => r.id,
    boxPair: (r) => w["$unbox.i32"](w["$box.i32"](r.id)),
    apply: (r) => w.$apply(target, r.packed),
    invoke: (r) => ctx.invoke(fn, r.args),
  };
  const asyncJobs = {};
  if (mode === "optimized") {
    Object.assign(sync, {
      parse: (r) => parseTarget(r.req.url),
      pack: (r) => bridge.args(r.values, signature.params),
      unpack: (r) => bridge.unpack(r.raw),
      toHost: (r) => toHost(ctx, shape, r.result),
      json: (r) => encodeJson(r.host.value),
      stringify: (r) => JSON.stringify(r.host.value),
      specialized: (r) => codec.invoke(r.id, r.zone, r.member),
      scalar: (r) => scalar.invoke(r.lanes),
      immediate: (r) => router.tryRespondSync(r.req, r.signal),
    });
    Object.assign(asyncJobs, {
      decode: (r) => request.decode(ctx, r.input),
      encode: (r) => response.encode(ctx, r.result),
      emptyTask: (r) => ctx.withRequest({ signal: r.signal }, async () => r.id),
      router: (r) => router.respond(r.req, new RequestLifetime(r.signal)),
    });
  }
  const jobs = [...Object.entries(sync), ...Object.entries(asyncJobs)];
  const samples = Object.fromEntries(jobs.map(([k]) => [k, []]));
  for (let round = 0; round < 6; round++) {
    for (const [key, job] of round % 2 ? jobs.toReversed() : jobs) {
      const sample = await batch(rows, job, !!asyncJobs[key]);
      if (round) samples[key].push(sample);
    }
  }
  return { calls: countCalls(route, rows[0]), samples };
}

async function batch(rows, job, asyncJob) {
  const count = 16384;
  const before = getHeapStatistics().total_allocated_bytes;
  const cpu = process.threadCpuUsage();
  const start = performance.now();
  let last;
  if (asyncJob) {
    for (let i = 0; i < count; i++) last = await job(rows[i % rows.length]);
  } else {
    for (let i = 0; i < count; i++) last = job(rows[i % rows.length]);
  }
  const elapsed = performance.now() - start;
  const delta = process.threadCpuUsage(cpu);
  const allocated = getHeapStatistics().total_allocated_bytes - before;
  assert.notEqual(last, undefined);
  return {
    threadUs: (delta.user + delta.system) / count,
    wallUs: (elapsed * 1000) / count,
    bytes: allocated / count,
  };
}

// Rewrap the instance's exports for one untimed application. The capture
// belongs to the original bridge, so carry its opaque handle into this one.
function countCalls({ ctx, fn, signature }, row) {
  const { exports: w, bridge } = ctx.machine;
  let calls = 0;
  const counted = Object.fromEntries(
    Object.entries(w).map(([key, f]) => [
      key,
      (...args) => {
        calls++;
        return f(...args);
      },
    ]),
  );
  const probe = new Bridge(ctx.artifact, counted);
  const catalog = probe.raw(bridge.pack(fn.captures[0], signature.params[0]));
  const args = probe.args([catalog, ...row.args], signature.params);
  const pack = calls;
  const result = counted.$apply(probe.token(fn.target), args);
  assert.deepEqual(probe.unpack(result), row.result);
  return { pack, apply: 1, unpack: calls - pack - 1 };
}
