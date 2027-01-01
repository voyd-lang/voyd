// The runtime builder and seed verification use the same ordered standard sources.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function librarySources() {
  const root = fileURLToPath(new URL("../packages", import.meta.url));
  const sources = {};
  for (const [pkg, prefix] of [
    ["std", "std"],
    ["web", "pkg::web"],
    ["auth", "pkg::auth"],
  ]) {
    const dir = join(root, pkg, "src");
    for (const path of readdirSync(dir, { recursive: true }).sort()) {
      if (!path.endsWith(".voyd") || path.endsWith(".test.voyd")) continue;
      const parts = path.slice(0, -5).split(/[\\/]/);
      if (parts.at(-1) === "pkg") parts.pop();
      const name = [prefix, ...parts].join("::");
      if (Object.hasOwn(sources, name))
        throw new Error("Duplicate bundled module " + name);
      sources[name] = readFileSync(join(dir, path), "utf8");
    }
  }
  return sources;
}
