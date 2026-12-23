import type { Config } from "@react-router/dev/config";
import { cp } from "node:fs/promises";
import { join } from "node:path";

const basename = process.env.GITHUB_PAGES_BASE_PATH?.trim() || "/";

export default {
  ssr: true,
  prerender: true,
  // Avoid runtime manifest patch requests on static hosts.
  routeDiscovery: {
    mode: "initial",
  },
  basename,
  async buildEnd({ reactRouterConfig, viteConfig }) {
    if (basename === "/") return;
    // Project Pages uploads the basename directory. Keep /std/ and the
    // public assets beside the prerendered pages under that same prefix.
    const target = join(reactRouterConfig.buildDirectory, "client", basename);
    await cp(viteConfig.publicDir, target, { recursive: true });
  },
} satisfies Config;
