import path from "node:path";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    {
      name: "voyd-analyzer",
      buildStart() {
        const { developmentCompiler } = createRequire(import.meta.url)(
          "../../scripts/selfhost/development.mjs",
        );
        const directory = path.dirname(developmentCompiler());
        for (const name of ["analysis.wasm", "build.json"]) {
          const fileName = "selfhost/" + name;
          this.emitFile({
            type: "asset",
            fileName,
            source: readFileSync(path.join(directory, name)),
          });
        }
      },
    },
  ],
  ssr: {
    noExternal: true,
    resolve: {
      conditions: ["voyd-source", "node"],
    },
  },
  build: {
    ssr: path.resolve(__dirname, "src/server.ts"),
    outDir: "dist",
    emptyOutDir: false,
    ssrEmitAssets: true,
    sourcemap: true,
    minify: false,
    target: "node18",
    rollupOptions: {
      output: {
        format: "cjs",
        entryFileNames: "server.js",
        inlineDynamicImports: true,
      },
    },
  },
});
