import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { server } from "../runner/server.mjs";
import { median } from "../runner/stats.mjs";
import { rates } from "./customers.mjs";
import { workloads } from "./cases.mjs";

export function settings(values) {
  const cases = values.cases?.split(",") ?? workloads;
  if (
    cases.some((n) => !workloads.includes(n)) ||
    new Set(cases).size !== cases.length
  )
    throw Error("Select distinct cases from " + workloads.join(","));
  const rounds = Number(values.rounds ?? 1);
  if (!Number.isSafeInteger(rounds) || rounds < 1)
    throw Error("Expected a positive number of rounds");
  const concurrency = Number(values.concurrency ?? 8);
  if (
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 256 ||
    concurrency % Number(values.clients)
  )
    throw Error(
      "Concurrency must be 1–256 and divisible by the number of clients",
    );
  const observe = values.observe;
  if (
    observe !== undefined &&
    (!["counters", "full"].includes(observe) || values.quick || values.rounds)
  )
    throw Error(
      "Use --observe counters or --observe full separately from --rounds and --quick",
    );
  const upstreamMs = Number(values["upstream-ms"] ?? 0);
  if (!Number.isSafeInteger(upstreamMs) || upstreamMs < 0 || upstreamMs > 1000)
    throw Error("Expected an upstream delay of 0–1000 milliseconds");
  const jsonFormat = values["json-format"] ?? "compact";
  if (!["compact", "reordered", "pretty"].includes(jsonFormat))
    throw Error("Expected --json-format compact, reordered or pretty");
  const rate = values.rate === undefined ? undefined : Number(values.rate);
  if (rate !== undefined && (!Number.isSafeInteger(rate) || rate < 1))
    throw Error("Expected a positive integer --rate in requests/second");
  const seed = values.seed === undefined ? undefined : Number(values.seed);
  if (
    seed !== undefined &&
    (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
  )
    throw Error("Expected a 32-bit unsigned --seed");
  return {
    cases,
    rounds,
    concurrency,
    observe,
    upstreamMs,
    jsonFormat,
    rate,
    seed,
  };
}

export async function requests({ run, out, options }) {
  const { cases, rounds, concurrency, observe } = options;
  const names = Object.keys(run.results);
  const file = join(out, observe ? "profiles.json" : "results.json");
  await withAccounts({ out, ...options }, async (service) => {
    run.options = options;
    run.profile = {
      ...run.profile.server,
      concurrency,
      rate: options.rate,
      seed: options.seed,
      upstreamMs: options.upstreamMs,
      jsonFormat: options.jsonFormat,
    };
    const target = (name) => ({
      name,
      command: process.execPath,
      nodeResources: !observe,
      args: ["requests/app.mjs", name, service],
    });
    if (observe) {
      const { measureProfiles } = await import("../profile/requests.mjs");
      run.profiles = await measureProfiles({
        names,
        cases,
        target,
        profile: run.profile,
        out,
        observe,
      });
      return;
    }
    run.processes = [];
    const orders =
      names.length === 1
        ? { forward: names }
        : { forward: names, reverse: names.toReversed() };
    for (let round = 1; round <= rounds; round++) {
      for (const workload of cases) {
        for (const [order, sequence] of Object.entries(orders)) {
          for (const name of sequence) {
            const result = await server(target(name), {
              ...run.profile,
              workload,
            });
            console.log(
              round,
              order,
              workload,
              name,
              Math.round(result.requestsPerSecond),
              result.p95Ms.toFixed(3),
              result.audit.checked,
            );
            run.processes.push({ round, order, workload, name, ...result });
          }
        }
      }
    }
    run.summary = summarize(run.processes, cases, names);
    console.table(run.summary);
  });
  writeFileSync(file, JSON.stringify(run, null, 2) + "\n");
  console.log("Verified results saved in", file);
}

export async function withAccounts(
  { out, concurrency, upstreamMs = 0 },
  measure,
) {
  const dir = mkdtempSync(join(out, "accounts-"));
  const path = join(dir, "rates.bin");
  const upstream = new Worker(new URL("./upstream.mjs", import.meta.url), {
    workerData: upstreamMs,
  });
  try {
    writeFileSync(path, rates);
    const [port] = await once(upstream, "message");
    return await measure(JSON.stringify({ port, path, concurrency }));
  } finally {
    await upstream.terminate();
    rmSync(dir, { recursive: true, force: true });
  }
}

function summarize(processes, cases, names) {
  return cases.map((workload) => {
    const row = { workload };
    for (const name of names) {
      const xs = processes.filter(
        (x) => x.workload === workload && x.name === name,
      );
      row[name + " req/s"] = Math.round(
        median(xs.map((x) => x.requestsPerSecond)),
      );
      row[name + " p95 ms"] = +median(xs.map((x) => x.p95Ms)).toFixed(4);
      row[name + " p99 ms"] = +median(xs.map((x) => x.p99Ms)).toFixed(4);
      if (xs[0].dispatchLag)
        row[name + " p95 lag ms"] = +median(
          xs.map((x) => x.dispatchLag.p95Ms),
        ).toFixed(4);
    }
    return row;
  });
}
