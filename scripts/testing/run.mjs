import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const local = {
  turbo: "turbo/bin/turbo",
  vitest: "vitest/vitest.mjs",
};

export function run(command, args, overrides = {}) {
  const program =
    command === "npm"
      ? process.env.npm_execpath
      : command === "node"
        ? undefined
        : resolve(root, "node_modules", local[command]);
  const executable = command === "npm" && !program ? "npm" : process.execPath;
  const params = program ? [program, ...args] : args;
  const env = { ...process.env, ...overrides };
  for (const key of [
    "VOYD_THROUGH",
    "VOYD_MEASURE",
    "VOYD_CONFORMANCE_ADAPTER",
  ])
    delete env[key];
  const result = spawnSync(executable, params, {
    cwd: root,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
