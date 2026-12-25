import assert from "node:assert/strict";
import { on } from "node:events";
import { Agent, get, request as send } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import * as extended from "../requests/cases.mjs";

const { port, index, clients, concurrency, workload, jsonFormat, rate, seed } =
  workerData;
const routeAt = extended.routeSelector(workload, seed);
const sockets = concurrency / clients;
const agent = new Agent({ keepAlive: true, maxSockets: sockets });
const client = { host: "127.0.0.1", port, agent, timeout: 10000 };
let cases, results;
let first = true;
for await (const [message] of on(parentPort, "message")) {
  switch (message.action) {
    case "prepare": {
      if (first && index === 0) await preflight();
      first = false;
      const count = message.count / clients;
      cases = Array.from({ length: count }, (_, i) => {
        const id = message.offset + index * count + i;
        return workload
          ? extended.scenario(routeAt(id), id, jsonFormat)
          : scenario(id);
      });
      results = new Array(count);
      parentPort.postMessage("ready");
      break;
    }
    case "run":
      parentPort.postMessage(await measure(message.start));
      break;
    case "verify":
      results.forEach((result, i) => verify(cases[i], result));
      parentPort.postMessage({
        latencies: results.map((result) => result.ms),
        lag: rate ? results.map((result) => result.lag) : undefined,
      });
      break;
  }
}

async function preflight() {
  const checks = workload
    ? extended.preflight(workload, jsonFormat)
    : [
        product(0),
        product(511),
        product(512),
        quote(0, 0, false),
        quote(99999, 4, true),
        quote(1, 5, true),
        quote(100000, 1, false),
      ];
  for (const check of checks) verify(check, await request(client, check));
}

async function measure(start) {
  let next = 0;
  async function worker() {
    while (next < cases.length) {
      const i = next++;
      // A slow completion never moves a scheduled arrival to a later time.
      // Keep overdue work queued locally and include that wait in latency.
      let due;
      if (rate) {
        due = start + ((i * clients + index) * 1000) / rate;
        let remaining;
        while ((remaining = due - performance.now()) > 0)
          await sleep(remaining);
      }
      results[i] = await request(client, cases[i], due);
    }
  }
  start ??= performance.now();
  await Promise.all(Array.from({ length: sockets }, worker));

  return { start, end: performance.now() };
}

function request(client, { path, payload, contentType }, due) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const receive = (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("error", reject);
      response.on("end", () =>
        resolve({
          ms: performance.now() - (due ?? start),
          lag: due === undefined ? undefined : start - due,
          body,
          status: response.statusCode,
          type: response.headers["content-type"],
        }),
      );
    };
    const req =
      payload === undefined
        ? get({ ...client, path }, receive)
        : send(
            {
              ...client,
              path,
              method: "POST",
              headers: {
                "Content-Type": contentType ?? "application/json",
                "Content-Length": Buffer.byteLength(payload),
              },
            },
            receive,
          );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(Error("HTTP timeout on " + path)));
    if (payload !== undefined) req.end(payload);
  });
}

function verify(expected, actual) {
  assert.equal(
    actual.status,
    expected.status,
    expected.path + " " + actual.body,
  );
  assert.match(actual.type, /^application\/json\b/);
  assert.deepEqual(JSON.parse(actual.body), expected.body, expected.path);
}

function scenario(i) {
  if (i % 5 === 0) return product((i * 137) % 512);
  return quote((i * 7919) % 100000, Math.floor(i / 5) % 5, i % 2 === 0);
}

function product(id) {
  const price = id >= 512 ? 0 : 100 + ((id * 137) % 4900);
  const stock = id >= 512 ? 0 : 2 + ((id * 13) % 23);
  return {
    path: "/api/products/" + id,
    status: id >= 512 ? 404 : 200,
    body: { id, price, stock },
  };
}

function quote(id, zone, member) {
  const path = `/api/quotes/${id}?zone=${zone}&member=${member}`;
  if (zone > 4 || id > 99999) {
    return {
      path,
      status: 422,
      body: {
        items: 0,
        subtotal: 0,
        discount: 0,
        tax: 0,
        shipping: 0,
        total: 0,
      },
    };
  }
  let items = 0;
  let subtotal = 0;
  for (let line = 0; line < 12; line++) {
    const { price, stock } = product((id * 31 + line * 47) % 512).body;
    const qty = Math.min(stock, 1 + ((id + line * 3) % 8));
    items += qty;
    subtotal += qty * price;
  }
  const discount = member ? Math.floor(subtotal / 10) : 0;
  const tax = Math.floor(((subtotal - discount) * (5 + zone)) / 100);
  const shipping = subtotal >= 100000 ? 0 : 300 + zone * 100;
  const total = subtotal - discount + tax + shipping;
  return {
    path,
    status: 200,
    body: { items, subtotal, discount, tax, shipping, total },
  };
}
