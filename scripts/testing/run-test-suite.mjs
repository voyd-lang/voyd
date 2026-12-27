import { run } from "./run.mjs";

const flags = process.argv.slice(2);
const unknown = flags.filter(
  (flag) => !["--force", "--affected"].includes(flag),
);
if (unknown.length)
  throw new Error("Unsupported suite flags " + unknown.join(" "));

// Product tests live with their owners. The canonical acceptance pair and
// cross-workspace tooling each have a separate, explicit root invocation.
run("turbo", [
  "run",
  "test",
  ...flags,
  "--concurrency=4",
  "--output-logs=new-only",
]);
run("npm", ["run", "test:tooling"]);
run("npm", ["run", "test:acceptance"]);
run("npm", ["run", "test:e2e", "-w", "@voyd-lang/cli"], {
  VOYD_CLI_E2E_RUNTIME: "source",
});
run("npm", ["run", "test:dist"]);
