import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, createServer } from "vite";
import { validateArchive } from "../release/archive.mjs";
import {
  readJson,
  releaseTargets,
  repoRoot,
  writeJson,
} from "../release/manifest.mjs";
import { run } from "./run.mjs";

const products = ["@voyd-lang/cli", "@voyd-lang/sdk", "@voyd-lang/markdown"];
const renderer = "voyd:markdown/renderer@2";

// Build once before packing. Skip lifecycle scripts so the tarballs exercise
// exactly those outputs, without regenerating the checked-in adapter contract.
run("turbo", [
  "run",
  "build",
  "--output-logs=errors-only",
  ...products.map((name) => `--filter=${name}...`),
]);
const root = mkdtempSync(join(realpathSync(tmpdir()), "voyd-distribution-"));
try {
  installArchives();
  writeConsumers();
  checkConsumers();
  await checkBrowser();
  console.log(
    "Verified the installed CLI, Markdown adapter, SDK and Vite browser imports.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

function installArchives() {
  // Use the exact third-party packages installed by npm ci. --install-links
  // copies them into this project, so no imports use workspace symlinks or
  // rely on registry metadata being available in the user's npm cache.
  const names = new Set(products);
  const workspaces = [];
  const dependencies = {};
  for (const name of names) {
    const location = join(repoRoot, "node_modules", name);
    const pkg = readJson(join(location, "package.json"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) names.add(dep);
    if (Object.hasOwn(releaseTargets, name)) workspaces.push(name);
    else dependencies[name] = pathToFileURL(location).href;
  }
  const archives = JSON.parse(
    npm(repoRoot, [
      "pack",
      "--pack-destination",
      root,
      "--json",
      ...workspaces.flatMap((name) => ["--workspace", name]),
    ]),
  );
  assert.equal(archives.length, workspaces.length);
  for (const archive of archives) {
    validateArchive(archive);
    dependencies[archive.name] = `file:./${archive.filename}`;
  }
  writeJson(join(root, "package.json"), {
    name: "voyd-distribution-consumer",
    private: true,
    type: "module",
    dependencies,
  });
  npm(root, ["install", "--install-links", "--no-audit", "--no-fund"]);
  for (const name of names) {
    assert(
      lstatSync(join(root, "node_modules", name)).isDirectory(),
      `Linked dependency ${name}`,
    );
  }
  console.log(
    `Installed ${archives.length} Voyd tarballs in an isolated consumer.`,
  );
}

function npm(cwd, args) {
  const cli = process.env.npm_execpath;
  return execFileSync(
    cli ? process.execPath : "npm",
    [
      ...(cli ? [cli] : []),
      ...args,
      "--offline",
      "--ignore-scripts",
      "--cache",
      join(root, ".cache"),
    ],
    { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
}

function writeConsumers() {
  const installedSource = join(root, "node_modules/@voyd-lang/markdown/src");
  const files = readdirSync(installedSource)
    .filter((name) => name.endsWith(".voyd"))
    .map((name) => [
      "markdown/" + name,
      readFileSync(join(installedSource, name), "utf8"),
    ]);
  writeJson(join(root, "files.json"), Object.fromEntries(files));
  writeFileSync(
    join(root, "main.voyd"),
    `use pkg::markdown::to_static

pub fn main() -> i32
  to_static("# Heading").len()
`,
  );
  writeFileSync(
    join(root, "browser.mts"),
    `import { createSdk } from "@voyd-lang/sdk/browser";
import adapter from "@voyd-lang/markdown/adapter";

export async function render(source: string, files: Record<string, string>) {
  const result = await createSdk().compile({ source, files, packages: { markdown: "markdown" } });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result.run<number>({ entryName: "main", adapters: [adapter] });
}
`,
  );
  writeFileSync(
    join(root, "consumer.mts"),
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSdk, loadVoydPackageAdapters } from "@voyd-lang/sdk";
import { parse } from "@voyd-lang/sdk/compiler";
import { createSdk as createDeno } from "@voyd-lang/sdk/deno";
import { generateDocumentation } from "@voyd-lang/sdk/doc-generation";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { render } from "./browser.mts";

const entryPath = "main.voyd";
const source = readFileSync(entryPath, "utf8");
assert.ok(parse({ file: entryPath, source }).declarations.length);
assert.deepEqual((await generateDocumentation({ entryPath })).diagnostics, []);
const result = await createSdk().compile({ entryPath, optimize: true });
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const wasm = result.wasm;
const adapters = await loadVoydPackageAdapters({ wasm, interfaceIds: ["${renderer}"] });
assert.equal(await runWasm({ entryName: "main", wasm, adapters }), 2);
assert.equal(await createDeno().run({ entryName: "main", wasm, adapters }), 2);

const files = JSON.parse(readFileSync("files.json", "utf8"));
assert.equal(await render(source, files), 2);
`,
  );
}

function checkConsumers() {
  const cli = join(
    root,
    "node_modules",
    process.platform === "win32" ? "@voyd-lang/cli/bin/voyd.js" : ".bin/voyd",
  );
  const output = execFileSync(
    process.execPath,
    [cli, "--run", "--allow-adapter", renderer, "main.voyd"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  assert.equal(output.trim(), "2");
  const typescript = join(repoRoot, "node_modules/typescript/bin/tsc");
  const typeRoots = join(repoRoot, "node_modules/@types");
  const options = { cwd: root, stdio: "inherit" };
  execFileSync(
    process.execPath,
    [
      typescript,
      "--noEmit",
      "--strict",
      "--target",
      "esnext",
      "--module",
      "nodenext",
      "--typeRoots",
      typeRoots,
      "--types",
      "node",
      "--allowImportingTsExtensions",
      "consumer.mts",
    ],
    options,
  );
  for (const flags of [[], ["--conditions=development"]]) {
    execFileSync(process.execPath, [...flags, "consumer.mts"], options);
  }
}

async function checkBrowser() {
  const config = { root, configFile: false, logLevel: "error" };
  // Vite's development|production export condition uses NODE_ENV separately
  // from mode. Exercise both in the same test process without a listening port.
  process.env.NODE_ENV = "development";
  const server = await createServer({
    ...config,
    mode: "development",
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const transformed = await server.transformRequest("/browser.mts");
    assert.match(transformed.code, /@voyd-lang\/sdk\/dist\/browser\/index\.js/);
    assert.match(
      transformed.code,
      /@voyd-lang\/markdown\/dist\/host\/adapter\.js/,
    );
  } finally {
    await server.close();
  }
  process.env.NODE_ENV = "production";
  const bundle = await build({
    ...config,
    mode: "production",
    build: {
      target: "esnext",
      minify: false,
      write: false,
      lib: { entry: join(root, "browser.mts"), formats: ["es"] },
    },
  });
  const outputs = Array.isArray(bundle) ? bundle : [bundle];
  const chunks = outputs.flatMap(({ output }) =>
    output.filter((part) => part.type === "chunk"),
  );
  const entry = chunks.find(
    (chunk) => chunk.isEntry && chunk.exports.includes("render"),
  );
  assert(entry, "Missing browser entry in the production bundle");
  if (process.env.VOYD_BROWSER_TEST === "1") await checkChromium(entry, chunks);
}

async function checkChromium(entry, chunks) {
  const { launchChromium } = await import("./headless-chromium.mjs");
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    const origin = "https://voyd-distribution.test/";
    // Serve only the emitted chunks to a fresh browser context, without
    // starting an HTTP server or making any network requests.
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === origin)
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html>",
        });
      const chunk = chunks.find(({ fileName }) => origin + fileName === url);
      if (!chunk) return route.abort();
      return route.fulfill({
        contentType: "text/javascript",
        body: chunk.code,
      });
    });
    await page.goto(origin);
    const value = await page.evaluate(
      async ({ url, source, files }) => {
        const { render } = await import(url);
        return render(source, files);
      },
      {
        url: origin + entry.fileName,
        source: readFileSync(join(root, "main.voyd"), "utf8"),
        files: readJson(join(root, "files.json")),
      },
    );
    assert.equal(value, 2);
    console.log(
      "Ran the installed browser SDK and Markdown adapter in Chromium.",
    );
  } finally {
    await browser.close();
  }
}
