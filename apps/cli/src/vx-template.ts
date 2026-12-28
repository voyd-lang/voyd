export const vxFiles = ({
  staticSite,
  checkout,
}: {
  staticSite: boolean;
  checkout: boolean;
}) => ({
  "style.css": `@import "tailwindcss" source(none);
@plugin "@tailwindcss/typography";
@source "./src/**/*.voyd";
@source "./index.html";
`,
  "vite.config.js": `import { execFile } from "node:child_process";
import { relative } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import { ${checkout && !staticSite ? "defaultClientConditions, " : ""}defineConfig, normalizePath } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), voyd()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    watch: { ignored: [${staticSite ? '"**/.voyd-dev/**", ' : ""}"**/app.wasm"] },
  },${staticSite ? staticConfig : checkout ? checkoutConfig : ""}
});

// Let Vite update CSS in place. Reload the page once the new Wasm is ready.
function voyd() {
  return {
    name: "voyd",
    apply: "serve",
    configureServer(server) {
${staticSite ? pageMiddleware : ""}      const run = promisify(execFile);
      const args = [process.env.npm_execpath, "run", ${staticSite ? '"build", "--", "--dev"' : '"compile"'}];
      // execFile pipes stderr. Pass the terminal's color support through npm.
      const env = { ...process.env };
      if (env.FORCE_COLOR === undefined && process.stderr.hasColors?.()) env.FORCE_COLOR = "1";
      // Serialize builds and coalesce saves while the compiler is running.
      let pending = false;
      let running = false;
      async function rebuild() {
        pending = true;
        if (running) return;
        running = true;
        while (pending) {
          pending = false;
          try {
            await run(process.execPath, args, { env });
            if (!pending) server.ws.send({ type: "full-reload" });
          } catch (error) {
            const message = error.stderr || error.message;
            server.config.logger.error(message);
            server.ws.send({ type: "error", err: { message: stripVTControlCharacters(message), stack: "" } });
          }
        }
        running = false;
      }
      server.watcher.on("all", (_event, file) => {
        const path = normalizePath(relative(server.config.root, file));
        if (path.startsWith("src/") && path.endsWith(".voyd")) rebuild();${staticSite ? '\n        if (path === "index.html" || path === "render.mjs") rebuild();' : ""}
      });
    },${staticSite ? suppressShellReload : ""}
  };
}
`,
});

export const vxInstructions = `
Run \`npm run dev -- --host 127.0.0.1 --port 4100 --strictPort\` to choose a port.
Change the defaults in \`vite.config.js\`. Saving Voyd rebuilds the app and reloads
the page, resetting browser state. CSS edits update in place.

Tailwind scans \`src/**/*.voyd\` and \`index.html\`. Try adding \`class="text-teal-700"\`
to a heading. Use complete class names so Tailwind can find them. Wrap long-form
content in \`<article class="prose prose-lg">…</article>\` for Typography.
Add more \`@source\` paths in \`style.css\` for other directories.
`;

const checkoutConfig = `
  resolve: { conditions: [...defaultClientConditions, "voyd-source"] },`;

const staticConfig = `
  appType: "mpa",
  base: "./",
  build: {
    rollupOptions: {
      input: "style.css",
      output: { assetFileNames: "[name][extname]" },
    },
  },`;

const pageMiddleware = String.raw`      // Serve rendered pages at their public URLs, with Vite's CSS and HMR client.
      server.middlewares.use((req, res, next) => {
        const [path] = req.url.split("?");
        if (path === "/" || /^\/[a-z0-9-]+\.html$/.test(path)) {
          req.url = "/.voyd-dev" + (path === "/" ? "/index.html" : path) + req.url.slice(path.length);
        }
        next();
      });
`;

const suppressShellReload = `
    handleHotUpdate({ file }) {
      if (file.endsWith("/index.html")) return [];
    },`;
