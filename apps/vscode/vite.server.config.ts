import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  ssr: {
    noExternal: true,
    resolve: {
      conditions: ["voyd-source"],
    },
  },
  build: {
    ssr: path.resolve(__dirname, "src/server.ts"),
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: true,
    minify: false,
    target: "node16",
    rollupOptions: {
      output: {
        format: "cjs",
        entryFileNames: "server.js",
        inlineDynamicImports: true,
      },
    },
  },
});
