import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { encodeVxSeed } from "@voyd-lang/vx-dom/payload";
import { renderVxPage } from "@voyd-lang/vx-dom/server";
import {
  createSdk,
  generateBindings,
  type Grant,
  type SourcePolicy,
} from "./node.js";

/** Browser programs must reach a page through its shared contract. */
export const publicVxSources: SourcePolicy = ({ file }) =>
  file
    .split(/[\\/]/)
    .some((part) => part === "server" || part === "server.voyd")
    ? "Server only. Import the shared page instead."
    : undefined;

export type VxSiteOptions = {
  root?: string;
  /** The page loader and API start with independent, empty grant lists. */
  loaders?: readonly Grant[];
  api?: readonly Grant[];
};

/** Compile both entries before publishing either one. Never put server Wasm in Vite's root. */
export async function compileVxSite({
  root = process.cwd(),
  optimize = false,
}: { root?: string; optimize?: boolean } = {}) {
  const sdk = createSdk();
  const build = async (entry: string, sourcePolicy?: SourcePolicy) => {
    const result = await sdk.compile({
      entryPath: resolve(root, "src", entry + ".voyd"),
      optimize,
      sourcePolicy,
    });
    if (!result.success) {
      const errors = await Promise.all(
        result.diagnostics.map(async ({ span, message, code }) => {
          const source = await readFile(span.file, "utf8").catch(() => "");
          const lines = source.slice(0, span.start).split("\n");
          return (
            span.file +
            ":" +
            lines.length +
            ":" +
            ((lines.at(-1)?.length ?? 0) + 1) +
            " [" +
            code +
            "] " +
            message
          );
        }),
      );
      throw new Error(errors.join("\n"));
    }
    return result;
  };
  const browser = await build("browser", publicVxSources);
  const server = await build("server");
  const bindings = generateBindings(browser);
  const directory = join(root, "client", "generated");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "pages.ts"), bindings);
  await writeFile(join(directory, "app.wasm"), browser.wasm);
  if (optimize) {
    await mkdir(join(root, "dist"), { recursive: true });
    await writeFile(join(root, "dist", "server.wasm"), server.wasm);
  }
  return server.module;
}

/** Vite supplies browser assets. Voyd owns route matching, data and the API. */
export function vxSsr(options: VxSiteOptions = {}): Plugin {
  const root = resolve(options.root ?? process.cwd());
  const src = join(root, "src");
  const client = join(root, "client");
  const out = join(root, "dist", "client");
  let compiled: WebAssembly.Module;
  const start = async (
    server: ViteDevServer | PreviewServer,
    dev?: ViteDevServer,
  ) => {
    const sdk = createSdk();
    const launch = async (wasm: WebAssembly.Module) => {
      const api = await sdk.serveWebModule({
        wasm,
        port: 0,
        request: { grants: options.api },
      });
      await api.ready;
      return { wasm, api };
    };
    let active = await launch(compiled);
    let closed = false;
    server.httpServer?.once("close", () => {
      closed = true;
      void active.api.close();
    });
    if (dev) {
      dev.watcher.add(src);
      let pending = false;
      let running = false;
      const rebuild = async () => {
        pending = true;
        if (running) return;
        running = true;
        while (pending && !closed) {
          pending = false;
          try {
            const next = await launch(await compileVxSite({ root }));
            if (closed) {
              await next.api.close();
              break;
            }
            const previous = active;
            active = next;
            await previous.api.close();
            if (!pending && !closed) {
              // Publish the new transport and browser program together, after
              // the matching server is ready to answer the next request.
              for (const name of ["pages.ts", "app.wasm"]) {
                dev.moduleGraph.onFileChange(
                  join(client, "generated", name).replaceAll("\\", "/"),
                );
              }
              dev.ws.send({ type: "full-reload" });
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            dev.config.logger.error(message);
            dev.ws.send({ type: "error", err: { message, stack: "" } });
          }
        }
        running = false;
      };
      dev.watcher.on("all", (_, file) => {
        if (file.startsWith(join(src, "/")) && file.endsWith(".voyd"))
          void rebuild();
      });
    }
    const shell = join(dev ? client : out, "index.html");
    server.middlewares.use((req, res, next) => {
      const target = req.url ?? "/";
      const url = URL.parse(target, "http://localhost");
      if (!url || !target.startsWith("/") || /^\/[\\/]/.test(target)) {
        res.writeHead(400).end();
        return;
      }
      const path = url.pathname;
      const current = active;
      if (path.startsWith("/api/")) return proxyApi(req, res, current.api.port);
      const data = path === "/__vx/seed";
      if (
        !data &&
        path !== "/index.html" &&
        (!/^\/[a-zA-Z0-9_/-]*$/.test(path) || path.startsWith("/__"))
      )
        return next();
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        res.writeHead(405).end();
        return;
      }
      const route = data
        ? (url.searchParams.get("path") ?? "")
        : (path === "/index.html" ? "/" : path) + url.search;
      const split = route.indexOf("?");
      const query = split < 0 ? "" : route.slice(split);
      const location = {
        path: split < 0 ? route : route.slice(0, split),
        query,
        params: Array.from(new URLSearchParams(query), ([name, value]) => ({
          name,
          value,
        })),
      };
      const send = async () => {
        const seed = await sdk.run<
          { $variant: "Some"; value: unknown } | { $variant: "None" }
        >({
          wasm: current.wasm,
          entryName: "request",
          args: [location],
          grants: options.loaders,
        });
        res.setHeader("Cache-Control", "no-store");
        if (seed.$variant === "None") {
          res
            .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
            .end("Page not found");
          return;
        }
        const payload = { version: 1, value: seed.value };
        if (data) {
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(encodeVxSeed(payload));
          return;
        }
        const tree = await sdk.run({
          wasm: current.wasm,
          entryName: "page",
          args: [seed.value],
        });
        const { html, seedData } = renderVxPage({ tree, seed: payload });
        const source = await readFile(shell, "utf8");
        const document = dev
          ? await dev.transformIndexHtml(path, source)
          : source;
        // Only transform the template. Never pass user data to Vite transforms.
        const slot = '<div id="app"></div>';
        if (!document.includes(slot))
          throw new Error("Missing VX mount in index.html");
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(
            document.replace(
              slot,
              () =>
                '<div id="app">' +
                html +
                '</div><script type="application/json" id="vx-seed">' +
                seedData +
                "</script>",
            ),
          );
      };
      void send().catch((error) => {
        server.config.logger.error(String(error));
        if (!res.headersSent)
          res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("Unable to render this page");
      });
    });
  };
  return {
    name: "voyd:vx-ssr",
    async config(_, env) {
      compiled = env.isPreview
        ? await WebAssembly.compile(
            new Uint8Array(await readFile(join(root, "dist", "server.wasm"))),
          )
        : await compileVxSite({ root, optimize: env.command === "build" });
      return {
        root: client,
        appType: "custom",
        build: { outDir: out, emptyOutDir: true, assetsInlineLimit: 0 },
        server: {
          watch: { ignored: ["**/client/generated/**"] },
          fs: {
            allow: [client, join(root, "node_modules")],
            deny: [
              ".env",
              ".env.*",
              "*.{crt,pem}",
              "**/.git/**",
              "**/*.voyd",
              "**/server.wasm",
              "**/*.mdb",
            ],
          },
        },
      };
    },
    configureServer: (server) => start(server, server),
    configurePreviewServer: (server) => start(server),
  };
}

// Only relay API requests to the loopback port owned by this site's Voyd server.
function proxyApi(req: IncomingMessage, res: ServerResponse, port: number) {
  const upstream = request(
    {
      hostname: "127.0.0.1",
      port,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}
