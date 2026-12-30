import { join } from "node:path";
import { createSdk, type SourcePolicy, type VoydSdk } from "@voyd-lang/sdk";
import { renderVxPage } from "@voyd-lang/vx-dom";
import { Transport, type TransportHandlers } from "./transport.generated.js";

/** In-process stand-in for two builds and a request to the origin. */
export async function buildSocial(sdk: VoydSdk<unknown>, optimize = false) {
  const server = await sdk.compile({
    entryPath: join(src, "server.voyd"),
    optimize,
  });
  if (!server.success) throw new Error(JSON.stringify(server.diagnostics));
  const browser = await sdk.compile({
    entryPath: join(src, "browser.voyd"),
    sourcePolicy: publicSources,
    optimize,
  });
  if (!browser.success) throw new Error(JSON.stringify(browser.diagnostics));

  const request = (path: string, revision: number) =>
    server.run<Seed>({ entryName: "request", args: [path, revision] });
  return {
    server,
    browser,
    async render(path: string) {
      const value = await request(path, 1);
      const tree = await server.run({ entryName: "page", args: [value] });
      return renderVxPage({ tree, seed: { version: 1, value } });
    },
    transport: Transport.fetch((path) => request(path, 2)),
  };
}

type Seed = Awaited<ReturnType<TransportHandlers["fetch"]>>;
export const src = join(import.meta.dirname, "src");
export const publicSources: SourcePolicy = ({ file }) =>
  file.split("/").some((part) => part === "server" || part === "server.voyd")
    ? "Server only. Import the shared page instead."
    : undefined;

if (process.argv[1] === import.meta.filename) {
  const app = await buildSocial(createSdk());
  const { html, seedData } = await app.render(
    process.argv[2] ?? "/people/ada/media",
  );
  console.log(html);
  console.log(seedData);
}
