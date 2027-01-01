import { run } from "./run.mjs";
run("turbo", [
  "run",
  "build",
  "--filter=voyd.dev...",
  "--output-logs=errors-only",
]);
run("npm", ["-w", "voyd.dev", "run", "test:browser"]);
run("node", [
  "--conditions=voyd-source",
  "--import",
  "tsx",
  "scripts/testing/storage-browser.mjs",
]);
run("node", [
  "--conditions=voyd-source",
  "--import",
  "tsx",
  "scripts/testing/auth-browser.mjs",
]);
run("node", ["scripts/native/auth-oidc.mjs", "--browser", "--node-only"]);
run("node", ["--import", "tsx", "examples/reading-room/check-browser.mjs"], {
  NODE_ENV: "production",
});
run("vitest", ["run", "tests/integration/src/vx.test.ts", "-t", "Chromium"], {
  VOYD_BROWSER_TEST: "1",
});
