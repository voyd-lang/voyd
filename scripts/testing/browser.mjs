import { run } from "./run.mjs";
run("turbo", [
  "run",
  "build",
  "--filter=voyd.dev...",
  "--output-logs=errors-only",
]);
run("npm", ["-w", "voyd.dev", "run", "test:browser"]);
run("node", ["--import", "tsx", "examples/reading-room/check-browser.mjs"], {
  NODE_ENV: "production",
});
run("vitest", ["run", "tests/integration/src/vx.test.ts", "-t", "Chromium"], {
  VOYD_BROWSER_TEST: "1",
});
