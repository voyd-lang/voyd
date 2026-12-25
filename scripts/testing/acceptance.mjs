import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import "../bundle-sources.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const env = { ...process.env };
delete env.VOYD_THROUGH;
delete env.VOYD_MEASURE;
delete env.VOYD_CONFORMANCE_ADAPTER;
const args = [
  join(root, "node_modules/vitest/vitest.mjs"),
  "run",
  "tests/conformance/acceptance/language.test.ts",
];
if (process.argv.includes("--measure")) {
  env.VOYD_MEASURE = "1";
  args.push("-t", "Implementation budgets");
}
const result = spawnSync(process.execPath, args, {
  cwd: root,
  env,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
