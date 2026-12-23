import { run } from "./run.mjs";
run("turbo", [
  "run",
  "build",
  "--filter=@voyd-lang/cli...",
  "--filter=voyd-vscode...",
  "--output-logs=errors-only",
]);
run("npm", ["run", "test:e2e", "-w", "@voyd-lang/cli"], {
  VOYD_CLI_E2E_RUNTIME: "dist",
});
run("npm", ["run", "test:dist-smoke", "-w", "@voyd-lang/cli"]);
for (const runtime of ["dist", "vscode"])
  run(
    "vitest",
    ["run", "packages/language-server/src/__tests__/server.test.ts"],
    { VOYD_LSP_RUNTIME: runtime },
  );
