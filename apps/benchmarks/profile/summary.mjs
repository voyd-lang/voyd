import { samples } from "./samples.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../runner/build.mjs";
import { median } from "../runner/stats.mjs";

const read = (name) =>
  JSON.parse(readFileSync(join(root, "out/profile", name + ".json"), "utf8"));
for (const name of process.argv.slice(2)) {
  const batches = read(name + "-counters");
  const elapsed = batches.reduce((total, b) => total + b.elapsedMs, 0);
  const gc = batches.reduce((total, b) => total + b.gcMs, 0);
  console.log(
    name,
    ((100 * gc) / elapsed).toFixed(2) + "% in GC",
    Object.fromEntries(
      Object.keys(batches[0]).map((key) => [
        key,
        median(batches.map((b) => b[key])),
      ]),
    ),
  );
  if (!existsSync(join(root, "out/profile", name + "-cpu.json"))) continue;
  const cpu = read(name + "-cpu");
  const { active, groups } = samples(cpu, read(name + "-heap"), 96000);
  console.log("non-idle ticks", active);
  console.table(groups);
}
