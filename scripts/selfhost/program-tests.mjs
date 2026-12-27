// Run the parallel program suite against a stage built by bootstrap.mjs.
// This is also the isolated pool comparison used in docs/testing/README.md.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const stage = resolve(root, "build/selfhost/stage3.wasm");
const { values } = parseArgs({ options: { pool: { type: "string" } } });
if (values.pool !== undefined && !["threads", "forks"].includes(values.pool))
  throw new Error("--pool must be threads or forks");

// V-513. Node 26.15.1 lacks the fix for chromium.org issue 564326756.
// Isolate just this group and retain Vitest's default on other platforms.
const pool =
  values.pool ??
  (process.platform === "darwin" && process.arch === "arm64"
    ? "forks"
    : undefined);
const env = {
  ...process.env,
  VOYD_CONFORMANCE_ADAPTER: resolve(root, "scripts/selfhost/conformance.ts"),
  VOYD_SELFHOST_COMPILER: stage,
  VOYD_MEASURE: "1",
};
delete env.VOYD_THROUGH;
execFileSync(
  process.execPath,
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
    ...(pool ? [`--pool=${pool}`] : []),
    "--testTimeout",
    "60000",
    "--hookTimeout",
    "60000",
  ],
  { cwd: root, env, stdio: "inherit" },
);
