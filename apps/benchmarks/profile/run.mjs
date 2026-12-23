// Use the benchmark's unchanged clients, response oracle and batch barriers.
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build, root } from "../runner/build.mjs";
import { server } from "../runner/server.mjs";

const out = join(root, "out/profile");
mkdirSync(out, { recursive: true });
const profile = {
  clients: 4,
  concurrency: 8,
  warmup: 24000,
  requests: 24000,
  samples: 5,
};
const voyd = build("voyd");
const javascript = build("javascript");
const targetFor = (name) =>
  name === "javascript"
    ? javascript
    : name === "voyd"
      ? voyd
      : {
          name,
          command: process.execPath,
          args: ["profile/variant.mjs", name],
        };
const mode = process.argv[2];
const selected = process.argv.slice(3);
const order = [
  "voyd",
  "control",
  "noopt",
  "packed",
  "pure",
  "bridge",
  "bridge-pure",
  "dto",
  "codec",
  "both",
  "direct",
  "direct-packed",
  "javascript",
];
if (selected.some((name) => !order.includes(name)))
  throw Error("Unknown study target");
if (mode === "observe" || mode === "counters") {
  for (const target of selected.length
    ? selected.map(targetFor)
    : [voyd, javascript]) {
    for (const kind of mode === "counters"
      ? ["counters"]
      : ["counters", "cpu", "heap"]) {
      const file = join(out, target.name + "-" + kind + ".json");
      rmSync(file, { force: true });
      const hook = new URL("./observe.mjs", import.meta.url);
      hook.search = new URLSearchParams({
        kind,
        file,
        skip: 7 + profile.warmup,
        size: profile.requests,
      });
      console.log("Observing", target.name, kind);
      await server(
        { ...target, args: ["--import", hook.href, ...target.args] },
        profile,
      );
      const data = JSON.parse(readFileSync(file, "utf8"));
      console.log(
        kind === "counters"
          ? data
          : (data.nodes?.length ?? data.samples.length),
      );
    }
  }
} else if (mode === "compare") {
  const names = selected.length ? selected : [...order, ...order.toReversed()];
  const file = selected.length ? "subset.json" : "compare.json";
  const results = [];
  for (const name of names) {
    const target = targetFor(name);
    const result = await server(target, profile);
    results.push({ name, ...result });
    console.log(
      name,
      Math.round(result.requestsPerSecond),
      result.p95Ms.toFixed(3),
    );
    writeFileSync(
      join(out, file),
      JSON.stringify({ profile, results }, null, 2) + "\n",
    );
  }
} else throw Error("Expected observe or compare");
