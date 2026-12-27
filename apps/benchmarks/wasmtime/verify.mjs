import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { dir, readModule } from "./build.mjs";
import { withAccounts } from "../requests/run.mjs";
import { scenario } from "../requests/cases.mjs";
import { ready } from "../runner/server.mjs";
import { target } from "./requests.mjs";

export async function verify() {
  const voyd = new WebAssembly.Instance(readModule("requests")).exports;
  const w = new WebAssembly.Instance(readModule("server-bridge"), { voyd })
    .exports;
  w.init(1);
  const mem = Buffer.from(w.memory.buffer);
  const put = (body) => Buffer.from(body).copy(mem, 4096);
  const encoded = (size) => JSON.parse(mem.toString("utf8", 128, 128 + size));
  const values = [-2147483648, 2147483647, 0, -1, 100, 999, 10];
  assert.deepEqual(Object.values(encoded(w.encode(...values))), values);
  const compact = scenario("cart", 1, "compact").payload;
  assert.equal(w.decode(put(compact), 1), 1);
  for (let n = 0; n < compact.length; n++) assert.equal(w.decode(n, 1), 0);
  for (const invalid of [
    compact + "x",
    compact.replace("sku", "other"),
    compact.replace('{"sku"', '{"sku":0,"sku"'),
    compact.replace(/"quantity":\d+/, '"quantity":01'),
    compact.replace(/"customer":\d+/, '"customer":2147483648'),
    Buffer.concat([Buffer.from(compact), Buffer.from([255])]),
    JSON.stringify({
      customer: 2,
      zone: 1,
      lines: Array(65).fill({ sku: 0, quantity: 1 }),
    }),
  ])
    assert.equal(w.decode(put(invalid), 1), 0);
  assert.equal(w.decode(1048577, 1), 0);
  const checks = ["compact", "reordered", "pretty"].map((f, i) =>
    scenario("checkout", 27 + i, f),
  );
  for (const [i, c] of checks.entries()) {
    assert.equal(w.start(i + 1, 6, put(c.payload), 0, -1), -3);
    assert.equal(mem.readInt32LE(0), c.body.customer);
  }
  w.cancel(2);
  for (const i of [2, 0]) {
    const { body } = checks[i];
    assert.equal(w.resume(i + 1, (body.customer * 7 + 3) % 13), 200);
    assert.deepEqual(encoded(mem.readInt32LE(32)), body);
  }
  w.cancel(0);
  await withAccounts(
    { out: dir, concurrency: 8, upstreamMs: 250 },
    async (service) => {
      const { command, args } = target("both", service);
      const child = spawn(command, args, {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const closed = once(child, "close");
      try {
        const base = "http://127.0.0.1:" + (await ready(child));
        const post = (path, body, signal = AbortSignal.timeout(3000)) =>
          fetch(base + path, {
            method: "POST",
            body,
            signal,
            headers: { "content-type": "application/json" },
          });
        const wait = async (ok) => {
          const signal = AbortSignal.timeout(3000);
          for (;;) {
            const audit = await (
              await fetch(base + "/__audit", { signal })
            ).json();
            if (ok(audit.metrics)) return;
            await delay(5);
          }
        };
        const cancel = new AbortController();
        const pending = assert.rejects(
          post("/checkout", compact, cancel.signal),
          { name: "AbortError" },
        );
        await wait((m) => m.pending === 1);
        cancel.abort();
        await pending;
        await wait((m) => m.pending === 0 && m.cancelled === 1);
        const example = scenario("cart", 1, "compact");
        const escaped = compact
          .replace("customer", "\\u0063ustomer")
          .replace('"zone":0', '"zone":0e0');
        assert.deepEqual(
          await (await post("/cart", escaped)).json(),
          example.body,
        );
        for (const sample of checks) {
          const res = await post(sample.path, sample.payload);
          assert.equal(res.status, 200);
          assert.deepEqual(await res.json(), sample.body);
        }
        await wait(
          (m) => m.pending === 0 && m.fallback === 1 && m.decoded === 4,
        );
      } finally {
        child.kill();
        await closed;
      }
    },
  );
  console.log(
    "Verified codec bounds, fallback, interleaved suspension, client abort and recovery",
  );
}
