import { expect, it } from "vitest";
import {
  expectedReads,
  routeSelector,
  scenario,
} from "../../../apps/benchmarks/requests/cases.mjs";
import {
  resourceDelta,
  summarizeServer,
} from "../../../apps/benchmarks/runner/server.mjs";

it("shuffles reproducibly across worker boundaries without changing route weights", () => {
  const route = routeSelector("mixed", 73);
  const sequence = Array.from({ length: 100 }, (_, i) => route(i));
  const repeated = routeSelector("mixed", 73);
  for (const i of [95, 24, 25, 0, 12, 76])
    expect(repeated(i)).toBe(sequence[i]);
  const block = sequence.slice(0, 20);
  expect(block).not.toEqual(sequence.slice(20, 40));
  for (let i = 0; i < sequence.length; i += 20) {
    expect(sequence.slice(i, i + 20).toSorted()).toEqual(block.toSorted());
  }
  expect(expectedReads("mixed", 144000, 73)).toEqual({
    memory: 21602,
    file: 14402,
    remote: 36008,
  });
});

it("holds payloads and responses constant when replacing asynchronous routes", () => {
  const mixed = routeSelector("mixed", 197);
  const sync = routeSelector("sync", 197);
  for (let i = 0; i < 40; i++) {
    const a = scenario(mixed(i), i, "reordered");
    const b = scenario(sync(i), i, "reordered");
    expect(b.body).toEqual(a.body);
    expect(b.payload).toEqual(a.payload);
    expect([undefined, "memory"]).toContain(b.lookup);
  }
  expect(expectedReads("sync", 144000, 197)).toEqual({
    memory: 50402,
    file: 0,
    remote: 0,
  });
});

it("charges slow batches and queueing time while excluding warmup", () => {
  const batch = (elapsedMs, last) => ({
    elapsedMs,
    latencies: [...Array(9).fill(2), last],
    lag: [...Array(9).fill(1), last - 1],
  });
  const result = summarizeServer(
    { workload: "mixed", warmup: 10, rate: 1000 },
    batch(1000, 999),
    [batch(12, 2), batch(88, 75)],
  );
  expect(result.requestsPerSecond).toBe(200);
  expect(result.p95Ms).toBe(2);
  expect(result.p99Ms).toBe(75);
  expect(result.dispatchLag.p99Ms).toBe(74);
  expect(result.afterDispatch.p99Ms).toBe(1);
  expect(result.routes.cart.count).toBe(3);
  expect(result.routes.cart.maxMs).toBe(75);
});

it("subtracts startup counters and keeps the whole-process peak", () => {
  const start = {
    cpuUs: 7,
    userUs: 5,
    systemUs: 2,
    involuntarySwitches: 2,
    peakKiB: 12,
  };
  const end = {
    cpuUs: 18,
    userUs: 10,
    systemUs: 8,
    involuntarySwitches: 5,
    peakKiB: 21,
  };
  expect(resourceDelta(start, end)).toEqual({
    cpuUs: 11,
    userUs: 5,
    systemUs: 6,
    involuntarySwitches: 3,
    peakKiB: 21,
  });
  expect(() => resourceDelta(end, start)).toThrow("Invalid server counter");
});
