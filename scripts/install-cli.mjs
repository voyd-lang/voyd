import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { installGlobalCli } from "./release/global-cli.mjs";
import { run } from "./testing/run.mjs";

const { values } = parseArgs({
  options: { prefix: { type: "string" }, "pin-node": { type: "boolean" } },
});
run("node", ["scripts/bundle-sources.mjs"]);
run("turbo", [
  "run",
  "build",
  "--filter=@voyd-lang/cli...",
  "--output-logs=errors-only",
]);
installGlobalCli({
  prefix: values.prefix && resolve(values.prefix),
  pinNode: values["pin-node"],
});
