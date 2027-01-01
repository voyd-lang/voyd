import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
  type WebPolicy,
} from "./node.js";

/** Browser programs must reach a page through its shared contract. */
export const publicVxSources: SourcePolicy = ({ file, sourceRoot }) => {
  const name = file.startsWith(sourceRoot + "/")
    ? file.slice(sourceRoot.length + 1)
    : file;
  return name
    .split(/[\\/]/)
    .some((part) => part === "server" || part === "server.voyd")
    ? "Server only. Import the shared page instead."
    : undefined;
};

export type VxSiteOptions = {
  root?: string;
  /** The page loader and API start with independent, empty grant lists. */
  loaders?: readonly Grant[];
  api?: readonly Grant[];
  /** HTTP permissions for API requests only, including protected writes. */
  web?: WebPolicy;
};

/** Compile both entries before publishing either one. Never put server Wasm in Vite's root. */
export async function compileVxSite({
  root = process.cwd(),
  optimize = false,
}: { root?: string; optimize?: boolean } = {}) {
  const site = await prepareVxSite(resolve(root), optimize);
  site.publish();
  return site.module;
}

async function prepareVxSite(root: string, optimize = false) {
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
  return {
    module: server.module,
    // Publish in one event-loop turn with the API swap. Vite must never
    // serve an intermediate build while the new API is still starting.
    publish() {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "pages.ts"), bindings);
      writeFileSync(join(directory, "app.wasm"), browser.wasm);
      if (optimize) {
        mkdirSync(join(root, "dist"), { recursive: true });
        writeFileSync(join(root, "dist", "server.wasm"), server.wasm);
      }
    },
  };
}

function reserved(path: string) {
  return /^\/(?:api|__vx|node_modules|generated|assets)(?:\/|$)|^\/(?:@|__vite)/.test(
    path,
  );
}

/** Vite supplies browser assets. Voyd owns route matching, data and the API. */
export function vxSsr(options: VxSiteOptions = {}): Plugin {
  const root = resolve(options.root ?? process.cwd());
  const src = join(root, "src");
  const client = join(root, "client");
  const out = join(root, "dist", "client");
  const start = async (
    server: ViteDevServer | PreviewServer,
    dev?: ViteDevServer,
  ) => {
    const sdk = createSdk();
    const launch = async (wasm: WebAssembly.Module, publish?: () => void) => {
      const api = await sdk.serveWebModule({
        wasm,
        port: 0,
        request: { grants: options.api },
        web: options.web,
      });
      try {
        await api.ready;
        publish?.();
      } catch (error) {
        await api.close();
        throw error;
      }
      return { wasm, api };
    };
    const initial = dev ? await prepareVxSite(root) : undefined;
    let active = initial
      ? await launch(initial.module, initial.publish)
      : await launch(
          await WebAssembly.compile(
            new Uint8Array(await readFile(join(root, "dist", "server.wasm"))),
          ),
        );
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
            const site = await prepareVxSite(root);
            if (closed || pending) continue;
            const next = await launch(site.module);
            if (closed || pending) {
              await next.api.close();
              continue;
            }
            try {
              site.publish();
            } catch (error) {
              await next.api.close();
              throw error;
            }
            const previous = active;
            active = next;
            for (const name of ["pages.ts", "app.wasm"]) {
              dev.moduleGraph.onFileChange(
                join(client, "generated", name).replaceAll("\\", "/"),
              );
            }
            dev.ws.send({ type: "full-reload" });
            await previous.api.close();
          } catch (error) {
            if (closed || pending) continue;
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
      if (!data) {
        const dest = req.headers["sec-fetch-dest"];
        if (
          reserved(path) ||
          (typeof dest === "string" &&
            ["script", "style", "font", "image", "worker"].includes(dest))
        )
          return next();
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        res.writeHead(405).end();
        return;
      }
      if (path === "/index.html") {
        res.writeHead(302, { Location: "/" + url.search }).end();
        return;
      }
      const route = data
        ? (url.searchParams.get("path") ?? "")
        : path + url.search;
      const parsed = URL.parse(route, "http://localhost");
      if (
        !parsed ||
        parsed.pathname + parsed.search !== route ||
        !route.startsWith("/") ||
        route.startsWith("//") ||
        reserved(parsed.pathname) ||
        parsed.pathname === "/index.html"
      ) {
        res.writeHead(404).end();
        return;
      }
      const query = parsed.search;
      const location = {
        path: parsed.pathname,
        query,
        params: Array.from(parsed.searchParams, ([name, value]) => ({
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
        // Let Vite handle unmatched assets without excluding dots or leading
        // underscores from the application's route grammar.
        if (!data && seed.$variant === "None" && path.includes("."))
          return next();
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
      if (env.command === "build")
        await compileVxSite({ root, optimize: true });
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
