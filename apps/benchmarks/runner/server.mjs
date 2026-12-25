import { once } from "node:events";
import assert from "node:assert/strict";
import { expectedReads, preflight, routeSelector } from "../requests/cases.mjs";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createInterface } from "node:readline";
import { runtime } from "./build.mjs";

export const fullServerProfile = Object.freeze({
  clients: 4,
  concurrency: 8,
  warmup: 24000,
  requests: 24000,
  samples: 5,
});

export const steadyServerProfile = Object.freeze({
  ...fullServerProfile,
  warmup: 120_000,
  samples: 15,
});

export async function server(target, profile) {
  const { command, args, name } = target;
  const started = performance.now();
  const child = spawn(command, [...args, "server"], {
    ...runtime(name),
    stdio: [
      "ignore",
      "pipe",
      "inherit",
      ...(profile.workload && !target.audit ? ["ipc"] : []),
    ],
  });
  const stop = () => child.kill("SIGKILL");
  process.once("exit", stop);
  const closed = new Promise((resolve) => {
    child.once("close", resolve);
  });
  const workers = [];
  try {
    const port = await ready(child);
    const readyMs = performance.now() - started;
    for (let index = 0; index < profile.clients; index++) {
      workers.push(
        new Worker(new URL("./client.mjs", import.meta.url), {
          workerData: {
            port,
            seed: profile.seed,
            rate: profile.rate,
            workload: profile.workload,
            jsonFormat: profile.jsonFormat,
            index,
            clients: profile.clients,
            concurrency: profile.concurrency,
          },
        }),
      );
    }
    const batch = (count, offset) =>
      measure(workers, count, offset, profile.rate);
    const warmup = await batch(profile.warmup, 0);
    const initial = target.nodeResources
      ? await nodeAudit(child, "resources")
      : await target.afterWarmup?.(port, child);
    const runs = [];
    for (let i = 0; i < profile.samples; i++) {
      runs.push(
        await batch(profile.requests, profile.warmup + i * profile.requests),
      );
    }
    const count = profile.warmup + profile.samples * profile.requests;
    const audit = profile.workload
      ? await checkReads({
          child,
          target,
          port,
          workload: profile.workload,
          seed: profile.seed,
          count,
        })
      : undefined;
    if (initial) {
      const end = target.nodeResources
        ? await nodeAudit(child, "resources")
        : audit;
      Object.assign(audit, resourceDelta(initial, end));
    }
    return { readyMs, audit, ...summarizeServer(profile, warmup, runs) };
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    stop();
    await closed;
    process.off("exit", stop);
  }
}

async function checkReads({ child, target, port, workload, seed, count }) {
  const { reads, ...metrics } = target.audit
    ? await target.audit(port, child)
    : await nodeAudit(child);
  assert.deepEqual(
    reads,
    expectedReads(workload, count, seed),
    "Unexpected completed customer lookups",
  );
  return { checked: count + preflight(workload).length, reads, ...metrics };
}

async function nodeAudit(child, message = "audit") {
  const reply = once(child, "message", { signal: AbortSignal.timeout(5000) });
  child.send(message);
  const [reads] = await reply;
  return message === "audit" ? { reads } : reads;
}

export function ready(child) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const timeout = setTimeout(
    () => reject(Error("Timed out starting HTTP server")),
    30000,
  );
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(Error("HTTP server exited before startup with code " + code)),
  );
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const match = /^READY (\d+)$/.exec(line);
    if (match) resolve(Number(match[1]));
  });
  return promise.finally(() => clearTimeout(timeout));
}

// Each worker has its own HTTP client. Use a barrier before starting the
// clock and another before validating so verification cannot skew timings.
async function measure(workers, count, offset, rate) {
  const send = (command) =>
    Promise.all(
      workers.map(async (worker) => {
        const reply = once(worker, "message");
        worker.postMessage(command);
        return (await reply)[0];
      }),
    );
  await send({ action: "prepare", count, offset });
  // Node workers share a monotonic clock origin. Allow time to deliver
  // the schedule. Late starts are charged to the measured requests.
  const intervals = await send({
    action: "run",
    start: rate ? performance.now() + 10 : undefined,
  });
  const elapsedMs =
    Math.max(...intervals.map((r) => r.end)) -
    Math.min(...intervals.map((r) => r.start));
  const verified = await send({ action: "verify" });
  const latencies = verified.flatMap((r) => r.latencies);
  assert.equal(latencies.length, count);
  return {
    elapsedMs,
    latencies,
    lag: rate ? verified.flatMap((r) => r.lag) : undefined,
  };
}

export function resourceDelta(start, end) {
  const delta = { peakKiB: end.peakKiB };
  for (const key of [
    "cpuUs",
    "userUs",
    "systemUs",
    "voluntarySwitches",
    "involuntarySwitches",
    "allocated",
  ]) {
    if (start[key] === undefined && end[key] === undefined) continue;
    const value = end[key] - start[key];
    assert(
      Number.isFinite(value) && value >= 0,
      "Invalid server counter " + key,
    );
    delta[key] = value;
  }
  return delta;
}

// Pool every timed observation. A slow batch must count towards both the
// throughput denominator and the tail. Keep the individual batches too.
export function summarizeServer(profile, warmup, runs) {
  const latencies = runs.flatMap((r) => r.latencies);
  const lag = profile.rate ? runs.flatMap((r) => r.lag) : undefined;
  const elapsedMs = runs.reduce((total, r) => total + r.elapsedMs, 0);
  const routeAt = routeSelector(profile.workload, profile.seed);
  const routes = profile.workload
    ? Object.fromEntries(
        Object.entries(
          Object.groupBy(latencies, (_, i) => routeAt(profile.warmup + i)),
        ).map(([route, times]) => [route, percentiles(times)]),
      )
    : undefined;
  return {
    aggregation: "pooled",
    ...batchStats({ latencies, lag, elapsedMs }),
    routes,
    warmup: batchStats(warmup),
    runs: runs.map(batchStats),
  };
}

function batchStats({ latencies, lag, elapsedMs }) {
  return {
    elapsedMs,
    requestsPerSecond: (latencies.length * 1000) / elapsedMs,
    ...percentiles(latencies),
    dispatchLag: lag && percentiles(lag),
    afterDispatch: lag && percentiles(latencies.map((ms, i) => ms - lag[i])),
  };
}

function percentiles(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1];
  return {
    count: values.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    maxMs: sorted.at(-1),
  };
}
