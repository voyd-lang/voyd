import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsconfigPaths from "vite-tsconfig-paths";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

// Build a browser-friendly ESM bundle that avoids Node-only paths.
export default defineConfig({
  plugins: [
    tsconfigPaths({
      projects: [resolve(projectRoot, "tsconfig.dev.json")],
    }),
  ],
  build: {
    lib: {
      entry: resolve(projectRoot, "packages/sdk/src/browser.ts"),
      formats: ["es"],
      fileName: () => "browser/index.js",
    },
    rollupOptions: {
      // Keep the browser entry self-contained when the Node SDK loads
      // the bootstrap compiler lazily.
      output: { inlineDynamicImports: true },
      // Share the adapter identity registry with packages in the application.
      external: [
        "binaryen",
        "@voyd-lang/package-adapter",
        "@voyd-lang/package-adapter/runtime",
      ],
    },
    target: "esnext",
    sourcemap: true,
    outDir: resolve(projectRoot, "packages/sdk/dist"),
    emptyOutDir: false,
  },
});
