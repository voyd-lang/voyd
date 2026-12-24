import { once } from "node:events";
import assert from "node:assert/strict";
import { expectedReads, preflight } from "../requests/cases.mjs";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createInterface } from "node:readline";
import { runtime } from "./build.mjs";
import { median } from "./stats.mjs";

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
            workload: profile.workload,
            jsonFormat: profile.jsonFormat,
            index,
            clients: profile.clients,
            concurrency: profile.concurrency,
          },
        }),
      );
    }
    const batch = (count, offset) => measure(workers, count, offset);
    const warmup = await batch(profile.warmup, 0);
    await target.afterWarmup?.(port, child);
    const initial = target.nodeResources
      ? await nodeAudit(child, "resources")
      : undefined;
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
          count,
        })
      : undefined;
    if (initial) {
      const end = await nodeAudit(child, "resources");
      audit.cpuUs = end.cpuUs - initial.cpuUs;
      audit.peakKiB = end.peakKiB;
      audit.allocated = end.allocated - initial.allocated;
    }
    return {
      readyMs,
      audit,
      requestsPerSecond: median(runs.map((run) => run.requestsPerSecond)),
      p95Ms: median(runs.map((run) => run.p95Ms)),
      warmup,
      runs,
    };
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    stop();
    await closed;
    process.off("exit", stop);
  }
}

async function checkReads({ child, target, port, workload, count }) {
  const { reads, ...metrics } = target.audit
    ? await target.audit(port, child)
    : await nodeAudit(child);
  assert.deepEqual(
    reads,
    expectedReads(workload, count),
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
async function measure(workers, count, offset) {
  const send = (command) =>
    Promise.all(
      workers.map(async (worker) => {
        const reply = once(worker, "message");
        worker.postMessage(command);
        return (await reply)[0];
      }),
    );
  await send({ action: "prepare", count, offset });
  const intervals = await send({ action: "run" });
  const elapsedMs =
    Math.max(...intervals.map((r) => r.end)) -
    Math.min(...intervals.map((r) => r.start));
  const latencies = (await send({ action: "verify" }))
    .flat()
    .sort((a, b) => a - b);
  const percentile = (p) => latencies[Math.ceil(p * count) - 1];
  return {
    elapsedMs,
    requestsPerSecond: (count * 1000) / elapsedMs,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
  };
}
