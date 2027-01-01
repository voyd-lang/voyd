import { join } from "node:path";
import { defineConfig, loadEnv } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { vxSsr } from "@voyd-lang/sdk/vx-ssr";
import { passwordGrant, tokenGrants } from "@voyd-lang/sdk/auth";
import { grant, systemClock } from "@voyd-lang/sdk/grants";
import { openLmdbCollections } from "@voyd-lang/storage-lmdb";

export default defineConfig(({ mode }) => {
  const root = import.meta.dirname;
  const env = loadEnv(mode, root, "VOYD_");
  const site = { root };

  // Open once per server, never during build. Reuse the store on Voyd reloads.
  async function configure(server, port) {
    const store = await openLmdbCollections({
      path: join(root, ".data", "collections"),
      collections: (env.VOYD_COLLECTIONS ?? "users,sessions,limits")
        .split(",")
        .map((name) => name.trim()),
    });
    server.httpServer.once("close", () => store.close());
    site.api = [
      passwordGrant(),
      ...tokenGrants(),
      grant.clock(systemClock),
      ...store.grants({ collections: "readwrite" }),
    ];
    site.web = {
      origin: `http://localhost:${port}`,
      credentialCookies: [env.VOYD_SESSION_COOKIE ?? "__Host-session"],
    };
  }

  return {
    server: { host: "localhost", port: 5173, strictPort: true },
    preview: { host: "localhost", port: 4173, strictPort: true },
    plugins: [
      {
        name: "app:api",
        configureServer: (server) =>
          configure(server, server.config.server.port),
        configurePreviewServer: (server) =>
          configure(server, server.config.preview.port),
      },
      vxSsr(site),
      tailwindcss(),
    ],
  };
});
