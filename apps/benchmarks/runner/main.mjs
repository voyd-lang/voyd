import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { builders, build, revision, root } from "./build.mjs";
import { voydTargets } from "./compiler.mjs";
import { prepareQuotes, quoteTargets } from "../native/target.mjs";
import { fullServerProfile, steadyServerProfile, server } from "./server.mjs";
import { ray } from "./ray.mjs";
import { requests, settings } from "../requests/run.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    steady: { type: "boolean", default: false },
    clients: { type: "string", default: "4" },
    languages: { type: "string" },
    cases: { type: "string" },
    rounds: { type: "string" },
    rate: { type: "string" },
    seed: { type: "string" },
    concurrency: { type: "string" },
    "upstream-ms": { type: "string" },
    "json-format": { type: "string" },
    observe: { type: "string" },
    workload: { type: "string", default: "all" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(
    `npm run bench -- [--quick] [--workload all|server|ray|requests|sizes] [--languages ${Object.keys(builders).join(",")},voyd-selfhost] [--clients 1|2|4] [--out DIR]
  --workload ray [--steady]
  --workload server [--languages ${quoteTargets.join(",")}]
  --workload requests [--steady] [--cases local,effect,file,upstream,json,cart,checkout,mixed,sync] [--seed N] [--rate REQUESTS_PER_SECOND] [--concurrency 8] [--upstream-ms 0] [--json-format compact|reordered|pretty] [--rounds 1 | --observe counters|full]`,
  );
  process.exit(0);
}

const extended = values.workload === "requests";
const sizing = values.workload === "sizes";
const defaults = extended ? ["voyd", "javascript"] : Object.keys(builders);
const available = [
  ...defaults,
  "voyd-selfhost",
  ...(values.workload === "server" ? quoteTargets : []),
];
const names = values.languages?.split(",") ?? defaults;
if (
  new Set(names).size !== names.length ||
  names.some((name) => !available.includes(name))
)
  throw Error("Specify distinct languages from " + available.join(","));
if (!["all", "server", "ray", "requests", "sizes"].includes(values.workload))
  throw Error("Select --workload all, server, ray, requests or sizes");
if (
  values.steady &&
  ((!extended && values.workload !== "ray") || values.quick || values.observe)
)
  throw Error(
    "Use --steady with --workload ray or requests, without --quick or --observe",
  );
if (
  !extended &&
  [
    "cases",
    "rounds",
    "seed",
    "rate",
    "concurrency",
    "upstream-ms",
    "json-format",
    "observe",
  ].some((key) => values[key] !== undefined)
)
  throw Error("Request options require --workload requests");

const clients = Number(values.clients);
if (![1, 2, 4].includes(clients)) throw Error("Select --clients 1, 2 or 4");
const profile =
  values.quick || sizing
    ? {
        server: {
          clients,
          concurrency: 8,
          warmup: 200,
          requests: 500,
          samples: 2,
        },
        ray: { width: 96, height: 54, warmup: 2, samples: 4 },
      }
    : {
        server: {
          ...(extended && values.steady
            ? steadyServerProfile
            : fullServerProfile),
          clients,
        },
        ray: {
          width: 320,
          height: 180,
          warmup: values.steady ? 60 : 10,
          samples: values.steady ? 60 : 12,
        },
      };
const options = extended ? settings(values) : undefined;
const out = values.out
  ? resolve(values.out)
  : join(
      root,
      "out",
      extended ? "requests" : "",
      sizing
        ? "sizes"
        : values.steady
          ? "steady"
          : values.quick
            ? "quick"
            : "full",
    );
mkdirSync(out, { recursive: true });

const results = Object.fromEntries(names.map((name) => [name, {}]));
const cachedTargets = new Map();
function target(name, workload, optimized) {
  if (cachedTargets.has(name)) return cachedTargets.get(name);
  const built = build(name, workload, optimized);
  if (voydTargets.includes(name) || name === "javascript")
    cachedTargets.set(name, built);
  results[name].version = built.version;
  return built;
}
const run = {
  time: new Date().toISOString(),
  revision: revision(),
  platform: process.platform,
  os: release(),
  arch: process.arch,
  cpu: cpus()[0]?.model,
  node: process.version,
  workload: values.workload,
  profile,
  results,
};
if (sizing) {
  const { sizes } = await import("./sizes.mjs");
  await sizes({ run, out, target });
} else if (extended) {
  console.log(
    "Loopback HTTP/1.1, pooled client latency and throughput.",
    options.rate
      ? options.rate + " scheduled req/s including queueing."
      : "Closed loop.",
    options.concurrency,
    "connections,",
    options.upstreamMs,
    "ms upstream timer.",
    values.quick ? "Smoke check only." : "",
  );
  for (const name of names) target(name);
  await requests({ run, out, options });
} else await standard();

async function standard() {
  if (names.some((name) => quoteTargets.includes(name))) {
    for (const [name, target] of await prepareQuotes(names)) {
      cachedTargets.set(name, target);
      results[name].version = target.version;
    }
  }
  const jobs = Object.entries({ server, ray })
    .filter(
      ([workload]) => values.workload === "all" || workload === values.workload,
    )
    .map(([workload, measure]) => ({
      workload,
      measure,
      targets: names.map((name) => target(name, workload)),
    }));
  for (const { workload, measure, targets } of jobs) {
    if (workload === "server")
      console.log(
        "In-memory HTTP on loopback, 8 connections, closed loop. Use npm run bench:server for mixed I/O.",
        values.quick
          ? "Smoke check only."
          : "A single pass follows the listed order.",
      );
    for (const target of targets) {
      console.log("Running", target.name, workload);
      results[target.name][workload] = await measure(
        target,
        profile[workload],
        out,
      );
    }
  }

  writeFileSync(join(out, "results.json"), JSON.stringify(run, null, 2) + "\n");
  console.table(
    Object.fromEntries(
      names.map((name) => {
        const { server, ray } = results[name];
        return [
          name,
          {
            ...(server && {
              "HTTP req/s": Math.round(server.requestsPerSecond),
              "p95 ms": server.p95Ms.toFixed(3),
              "p99 ms": server.p99Ms.toFixed(3),
            }),
            ...(ray && {
              "ms/frame": ray.frameMs.toFixed(3),
              "frames/s": (1000 / ray.frameMs).toFixed(2),
            }),
          },
        ];
      }),
    ),
  );
  console.log("Verified results saved in", out);
}
