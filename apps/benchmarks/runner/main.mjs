import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { builders, build, root } from "./build.mjs";
import { server } from "./server.mjs";
import { ray } from "./ray.mjs";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    clients: { type: "string", default: "4" },
    languages: { type: "string", default: Object.keys(builders).join(",") },
    workload: { type: "string", default: "all" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(
    `npm run bench -- [--quick] [--workload all|server|ray] [--languages ${Object.keys(builders).join(",")}] [--clients 1|2|4] [--out DIR]`,
  );
  process.exit(0);
}

const names = values.languages.split(",");
if (
  new Set(names).size !== names.length ||
  names.some((name) => !Object.hasOwn(builders, name))
)
  throw Error(
    "Specify distinct languages from " + Object.keys(builders).join(","),
  );
if (!["all", "server", "ray"].includes(values.workload))
  throw Error("Select --workload all, server or ray");

const clients = Number(values.clients);
if (![1, 2, 4].includes(clients)) throw Error("Select --clients 1, 2 or 4");
const profile = values.quick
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
        clients,
        concurrency: 8,
        warmup: 24000,
        requests: 24000,
        samples: 5,
      },
      ray: { width: 320, height: 180, warmup: 10, samples: 12 },
    };
const out = values.out
  ? resolve(values.out)
  : join(root, "out", values.quick ? "quick" : "full");
mkdirSync(out, { recursive: true });

const targets = names.map(build);
const results = Object.fromEntries(
  targets.map(({ name, version }) => [name, { version }]),
);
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
for (const [workload, measure] of Object.entries({ server, ray })) {
  if (values.workload !== "all" && workload !== values.workload) continue;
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

function revision() {
  try {
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    return (
      git("rev-parse", "HEAD") + (git("status", "--porcelain") ? "-dirty" : "")
    );
  } catch {
    return null;
  }
}
