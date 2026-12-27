// Exercise the public compiler boundary with the shared language suites.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import "../bundle-sources.mjs";

const root = resolve(import.meta.dirname, "../..");
const stage = resolve(root, "build/selfhost/stage3.wasm");
const run = (args, env = process.env) =>
  execFileSync(process.execPath, args, { cwd: root, env, stdio: "inherit" });

run([
  "--conditions=voyd-source",
  "--import",
  "tsx",
  "scripts/selfhost/bootstrap.mjs",
]);
const env = {
  ...process.env,
  VOYD_CONFORMANCE_ADAPTER: resolve(root, "scripts/selfhost/conformance.ts"),
  VOYD_SELFHOST_COMPILER: stage,
  VOYD_MEASURE: "1",
};
delete env.VOYD_THROUGH;
run(
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "tests/conformance/src/conformance.test.ts",
    "tests/conformance/acceptance/language.test.ts",
    "tests/integration/src",
    ...["aggregates", "collections", "storage", "emit"].map(
      (suite) => `packages/compiler/src/codegen/__tests__/${suite}.test.ts`,
    ),
    "apps/site/app/playground/program.test.ts",
    // Concurrent Wasm tests intermittently hit SIGILL in Node 26 worker
    // threads on Apple Silicon. Keep parallelism with separate processes.
    ...(process.platform === "darwin" && process.arch === "arm64"
      ? ["--pool=forks"]
      : []),
    "--testTimeout",
    "60000",
    "--hookTimeout",
    "60000",
  ],
  env,
);

run(
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "packages/sdk/src/__tests__/sdk.test.ts",
    "-t",
    "maps a panic and its callers",
  ],
  env,
);

for (const mode of ["none", "voyd", "release"]) {
  run([
    "apps/cli/bin/vt.js",
    "test",
    "packages",
    "--runtime",
    "node",
    "--reporter",
    "minimal",
    "--fail-empty-tests",
    "--opt-level",
    mode,
    "--compiler",
    stage,
  ]);
}
