// Loaded only by the separate --memory pass of vx-static-build.mjs.
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isMainThread } from "node:worker_threads";

const dir = process.env.VOYD_STATIC_RSS;
if (dir && isMainThread) {
  const role = basename(process.argv[1] || "node");
  process.on("exit", () => {
    const kb = process.resourceUsage().maxRSS;
    writeFileSync(join(dir, String(process.pid)), JSON.stringify({ role, kb }));
  });
}
