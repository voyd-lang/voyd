import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { defineConfig } from "vite";
import compression from "vite-plugin-compression";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const reference = fileURLToPath(
  new URL("../../packages/reference/dist/index.js", import.meta.url),
);
const compiler = process.env.VOYD_DEV_COMPILER;
const baseDir = process.env.GITHUB_PAGES_BASE_PATH?.trim().replace(
  /^\/|\/$/g,
  "",
);

export default defineConfig({
  build: {
    assetsDir: baseDir ? `${baseDir}/assets` : "assets",
    copyPublicDir: !baseDir,
    target: "es2022",
  },
  server: { fs: { allow: [repoRoot] } },
  plugins: [
    {
      name: "api-docs-index",
      configureServer(server) {
        // Vite serves explicit files in public/, while a static host also
        // resolves directory URLs to index.html.
        server.middlewares.use((request, _response, next) => {
          if (request.url?.split("?")[0] === "/api/")
            request.url = "/api/index.html";
          next();
        });
      },
    },
    tailwindcss(),
    reactRouter(),
    compression({ algorithm: "gzip", ext: ".gz" }),
    compression({ algorithm: "brotliCompress", ext: ".br" }),
  ],
  // Watch the generated reference bundle as a local module in dev.
  resolve: {
    alias: {
      "@voyd-lang/reference": reference,
      ...(compiler && {
        "@voyd-lang/sdk/selfhost/compiler.wasm?url": compiler + "?url",
        "@voyd-lang/sdk/selfhost/runtime.wasm?url":
          join(dirname(compiler), "runtime.wasm") + "?url",
      }),
    },
    conditions: [
      "module",
      "browser",
      "development|production",
      ...(process.env.NODE_ENV === "production" ? [] : ["voyd-source"]),
    ],
  },
  optimizeDeps: {
    exclude: ["@voyd-lang/reference", "@voyd-lang/sdk", "@voyd-lang/vx-dom"],
    // Route modules and worker imports load lazily. Discover them up front so
    // the first navigation doesn't invalidate an in-flight Wasm import.
    include: [
      "@shikijs/monaco",
      "monaco-editor-core",
      "@voyd-lang/sdk > binaryen",
      "react-markdown",
      "rehype-slug",
      "remark-gfm",
      "shiki/core",
      "shiki/engine/oniguruma",
      "shiki/langs/bash.mjs",
      "shiki/langs/typescript.mjs",
      "shiki/themes/github-dark.mjs",
      "shiki/wasm",
    ],
    esbuildOptions: { target: "es2022" },
  },
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/binaryen")) return "binaryen";
        },
      },
    },
  },
});
