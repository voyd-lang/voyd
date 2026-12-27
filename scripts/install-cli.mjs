import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { installGlobalCli } from "./release/global-cli.mjs";
import { run } from "./testing/run.mjs";

const { values } = parseArgs({
  options: { prefix: { type: "string" }, "pin-node": { type: "boolean" } },
});
run("node", ["scripts/bundle-sources.mjs"]);
const scope = ["--filter=@voyd-lang/cli...", "--output-logs=errors-only"];
// Finish cleaning every dependency before building. A cache hit could
// restore obsolete files captured from an earlier incremental build.
run("turbo", ["run", "clean", ...scope]);
run("turbo", ["run", "build", "--force", ...scope]);
installGlobalCli({
  prefix: values.prefix && resolve(values.prefix),
  pinNode: values["pin-node"],
});
