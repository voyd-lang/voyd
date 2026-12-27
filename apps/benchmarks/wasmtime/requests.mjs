import assert from "node:assert/strict";
import { preflight } from "../requests/cases.mjs";
import { settings, withAccounts } from "../requests/run.mjs";
import {
  server,
  fullServerProfile,
  steadyServerProfile,
} from "../runner/server.mjs";
import { goTargets, nativeTarget, selfhostTargets } from "../native/target.mjs";
import { binary, compiler, dir } from "./build.mjs";

const variants = ["rows", "packed", "decode", "encode", "both"];
const previous = ["javascript", "voyd", "rust", ...variants, "drc", "null"];

const supported = [
  ...previous,
  ...goTargets,
  ...selfhostTargets,
  "native",
  "native-jit",
  "node-wasm",
  "rust-poll",
  "both-poll",
];

export async function compare({ save, values, quick, rounds, out }) {
  const names = values.targets?.split(",") ?? previous;
  if (
    names.some((n) => !supported.includes(n)) ||
    new Set(names).size !== names.length
  )
    throw Error("Select distinct targets from " + supported);
  const { cases, jsonFormat, concurrency, upstreamMs, rate, seed } = settings({
    ...values,
    clients: 4,
    cases: values.cases ?? "mixed",
  });
  const profile = {
    ...(values.steady ? steadyServerProfile : fullServerProfile),
    concurrency,
    upstreamMs,
    rate,
    seed,
    jsonFormat,
    ...(quick && { warmup: 200, requests: 500, samples: 2 }),
  };
  const results = [];
  console.log(
    "Local HTTP/1.1,",
    concurrency,
    "connections,",
    upstreamMs,
    "ms upstream timer.",
    rate ? rate + " scheduled req/s including queueing." : "Closed loop.",
    quick ? "Smoke check only." : "",
  );
  console.log(
    "Round, case, target, pooled req/s, p95 ms, p99 ms, verified responses",
  );
  await withAccounts({ out, concurrency, upstreamMs }, async (service) => {
    for (let round = 0; round < rounds; round++) {
      for (const workload of cases) {
        for (const name of round % 2 ? names.toReversed() : names) {
          const result = await server(target(name, service), {
            ...profile,
            workload,
          });
          if (["both", "both-poll", "decode", "drc", "null"].includes(name)) {
            const count = profile.warmup + profile.samples * profile.requests;
            const posted =
              workload === "mixed" || workload === "sync"
                ? count * 0.4
                : ["json", "cart", "checkout"].includes(workload)
                  ? count
                  : 0;
            const checks = preflight(workload, jsonFormat);
            assert.equal(
              result.audit.metrics.decoded,
              posted +
                checks.filter(
                  (c) => c.payload && c.status !== 400 && c.status !== 415,
                ).length,
            );
            assert.equal(
              result.audit.metrics.fallback,
              checks.filter((c) => c.status === 400).length,
            );
          }
          console.log(
            round,
            workload,
            name,
            Math.round(result.requestsPerSecond),
            result.p95Ms.toFixed(4),
            result.p99Ms.toFixed(4),
            result.audit.checked,
          );
          results.push({ round, name, workload, profile, ...result });
          save(results);
        }
      }
    }
  });
}
export function target(name, service) {
  if (
    [
      "native",
      "native-jit",
      "node-wasm",
      ...selfhostTargets,
      ...goTargets,
    ].includes(name)
  )
    return nativeTarget(name, service);
  if (name === "javascript" || name === "voyd")
    return {
      name,
      command: process.execPath,
      nodeResources: true,
      args: ["requests/app.mjs", name === "voyd" ? compiler : name, service],
    };
  const alternative = name === "drc" || name === "null";
  const snapshot = async (port) => {
    const response = await fetch("http://127.0.0.1:" + port + "/__audit", {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  return {
    name,
    command: binary,
    args: [
      "http",
      dir,
      alternative ? name : "copying",
      alternative ? "both" : name,
      service,
    ],
    afterWarmup: snapshot,
    audit: async (port) => {
      const metrics = await snapshot(port);
      if (name !== "rust" && name !== "rust-poll") {
        assert.equal(metrics.metrics.pending, 0);
        assert.equal(metrics.metrics.cancelled, 0);
      }
      return metrics;
    },
  };
}
