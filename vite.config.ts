import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsconfigPaths from "vite-tsconfig-paths";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

// Build a browser-friendly ESM bundle that avoids Node-only paths.
export default defineConfig({
  plugins: [
    {
      name: "voyd-browser-compiler",
      apply: "build",
      load(id) {
        if (id !== resolve(projectRoot, "packages/sdk/src/browser-inputs.ts"))
          return;
        const encoded = (name: string) =>
          JSON.stringify(
            readFileSync(
              resolve(
                projectRoot,
                "packages/sdk/dist/selfhost",
                name + ".wasm",
              ),
            ).toString("base64"),
          );
        // Keep the default assets addressable after a second bundler
        // relocates the browser entry. No filesystem, fetch or path setup.
        return `const decode = data => Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
let pending;
export function packagedInputs() {
  return pending ??= WebAssembly.compile(decode(${encoded("compiler")})).then(compiler => ({
    compiler, runtime: decode(${encoded("runtime")}), instrumentedRuntime: decode(${encoded("runtime-instrumented")})
  }));
}`;
      },
    },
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
      output: { chunkFileNames: "browser/[name]-[hash].js" },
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
