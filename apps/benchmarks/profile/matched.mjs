import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { build, root } from "../runner/build.mjs";
import { server } from "../runner/server.mjs";

const stock = build("javascript");
build("voyd");
const profile = {
  clients: 4,
  concurrency: 8,
  warmup: 24000,
  requests: 24000,
  samples: 5,
};
const fast = process.argv.includes("--routes");
const names = fast
  ? [
      "javascript",
      "objects",
      "scalar",
      "scalar-fast",
      "objects-fast",
      "scalar-packed-fast",
      "integers-fast",
    ]
  : ["javascript", "objects", "scalar", "scalar-packed", "integers"];
const results = [];
for (const name of [...names, ...names.toReversed()]) {
  const target =
    name === "javascript"
      ? stock
      : { name, command: process.execPath, args: ["profile/node.mjs", name] };
  const result = await server(target, profile);
  console.log(
    name,
    Math.round(result.requestsPerSecond),
    result.p95Ms.toFixed(3),
  );
  results.push({ name, ...result });
}
mkdirSync(join(root, "out/profile"), { recursive: true });
writeFileSync(
  join(root, "out/profile", fast ? "routes.json" : "matched.json"),
  JSON.stringify({ profile, results }, null, 2) + "\n",
);
