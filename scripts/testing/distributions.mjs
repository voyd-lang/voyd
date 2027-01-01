import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, createServer } from "vite";
import { installGlobalCli } from "../release/global-cli.mjs";
import { installArchives, offlineNpm } from "../release/local-packages.mjs";
import { readJson, repoRoot, writeJson } from "../release/manifest.mjs";
import { run } from "./run.mjs";

const products = [
  "@voyd-lang/auth",
  "@voyd-lang/cli",
  "@voyd-lang/sdk",
  "@voyd-lang/language-server",
  "@voyd-lang/markdown",
];
const renderer = "voyd:markdown/renderer@2";
const capabilityProgram = `@capability(id:"sample.lookup")
pub trait Lookup
  @operation(id: ".by_id")
  fn get(self, value: i64) -> String
  @operation(id: ".by_name")
  fn get(self, value: String) -> String
pub fn by_id(): Lookup -> String = Lookup::get(42i64)
pub fn by_name(): Lookup -> String = Lookup::get("voyd")
pub fn spin() -> void
  while true:
    void`;

// Build once before packing. Skip lifecycle scripts so the tarballs exercise
// exactly those outputs, without regenerating the checked-in adapter contract.
run("turbo", [
  "run",
  "build",
  "--output-logs=errors-only",
  ...products.map((name) => `--filter=${name}...`),
]);
const { componentParts } = await import("@voyd-lang/package-adapter");
const root = mkdtempSync(join(realpathSync(tmpdir()), "voyd-distribution-"));
try {
  await checkGlobalCli();
  installArchives(root, products);
  assert(
    !existsSync(join(root, "node_modules/@voyd-lang/compiler")),
    "Unexpected legacy compiler dependency",
  );
  writeConsumers();
  checkConsumers();
  await checkBrowser();
  console.log(
    "Verified the global and local CLI, language server, Markdown adapter, SDK and Vite browser imports.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function checkGlobalCli() {
  // Run before populating the consumer. A missing bundled dependency must
  // never be resolved by walking up to the consumer's node_modules.
  const prefix = join(root, "global install");
  const checkout = join(root, "checkout");
  const git = (...args) => execFileSync("git", ["-C", checkout, ...args]);
  mkdirSync(checkout);
  git("init", "--quiet");
  git(
    "-c",
    "user.name=Voyd",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "--no-gpg-sign",
    "--allow-empty",
    "-m",
    "fixture",
  );
  installGlobalCli({ prefix, checkout });
  const cli = (name, args, cwd = root) =>
    execFileSync(
      process.platform === "win32"
        ? join(prefix, name + ".cmd")
        : join(prefix, "bin", name),
      args,
      { cwd, shell: process.platform === "win32" },
    );
  writeFileSync(
    join(root, "global.voyd"),
    "pub fn main() -> i32\n  [6, 7].len() + 40\n",
  );
  const wasm = cli("voyd", ["build", "global.voyd", "--opt", "--out", "-"]);
  assert(WebAssembly.validate(wasm));
  writeFileSync(join(root, "global.wasm"), wasm);
  assert.equal(cli("vt", ["run", "global.wasm"]).toString().trim(), "42");
  // A private VX snapshot can be ahead of npm. Its generated starter must
  // resolve all three packages from the installation, with a registry opt-out.
  cli("voyd", ["bootstrap", "app", "--template", "vx-spa"]);
  const app = join(root, "app");
  const { devDependencies } = readJson(join(app, "package.json"));
  // Install the local links only. npm interprets file: paths differently
  // from a URL parser and may create dangling links for paths with spaces.
  writeJson(join(app, "package.json"), {
    private: true,
    devDependencies: Object.fromEntries(
      Object.entries(devDependencies).filter(([name]) =>
        name.startsWith("@voyd-lang/"),
      ),
    ),
  });
  offlineNpm(root, app, ["install", "--no-audit", "--no-fund"]);
  for (const name of ["cli", "sdk", "vx-dom"]) {
    const spec = devDependencies["@voyd-lang/" + name];
    assert.match(spec, /^file:/);
    const path = fileURLToPath(spec);
    assert(path.startsWith(prefix));
    assert.equal(
      realpathSync(join(app, "node_modules", "@voyd-lang", name)),
      realpathSync(path),
    );
    assert.equal(
      readJson(join(path, "package.json")).name,
      "@voyd-lang/" + name,
    );
  }
  cli("voyd", ["check", "src"], app);
  // Exercise the actual packaged starter with the installed SDK. The compiler
  // and generated transport must work without a checkout or a Vite server.
  cli("voyd", ["bootstrap", "pages", "--template", "vx-ssr"]);
  const pages = join(root, "pages");
  const bootstrap = readJson(join(pages, "package.json"));
  for (const name of ["auth", "storage-lmdb"]) {
    const path = fileURLToPath(bootstrap.devDependencies["@voyd-lang/" + name]);
    assert(path.startsWith(prefix));
    assert.equal(
      readJson(join(path, "package.json")).name,
      "@voyd-lang/" + name,
    );
  }
  const sdk = fileURLToPath(bootstrap.devDependencies["@voyd-lang/sdk"]);
  const entry = join(sdk, "dist/vx-ssr.js");
  const { compileVxSite } = await import(pathToFileURL(entry).href);
  const server = await compileVxSite({ root: pages });
  assert(server instanceof WebAssembly.Module);
  assert(
    WebAssembly.validate(
      readFileSync(join(pages, "client/generated/app.wasm")),
    ),
  );
  assert.match(
    readFileSync(join(pages, "client/generated/pages.ts"), "utf8"),
    /Pages/,
  );
  // Exercise both the shipped Voyd files and the lazy filesystem worker
  // before any parent node_modules can mask an incomplete installation.
  cli("voyd", ["bootstrap", "journal", "--template", "vx-static"]);
  const journal = join(root, "journal");
  const manifest = join(journal, "package.json");
  const starter = readJson(manifest);
  const localCli = starter.devDependencies["@voyd-lang/cli"];
  assert(fileURLToPath(localCli).startsWith(prefix));
  starter.devDependencies = { "@voyd-lang/cli": localCli };
  writeJson(manifest, starter);
  offlineNpm(root, journal, ["install", "--no-audit", "--no-fund"]);
  offlineNpm(root, journal, ["run", "pages"]);
  assert.match(
    readFileSync(join(journal, ".voyd-dev/index.html"), "utf8"),
    /<title>Salt &amp; Pine<\/title>/,
  );
  cli("vt", ["bootstrap", "shared", "--template", "vx-static", "--published"]);
  const shared = readJson(join(root, "shared", "package.json"));
  assert.match(shared.devDependencies["@voyd-lang/cli"], /^\^/);
  assert(!shared.devDependencies["@voyd-lang/vx-dom"]);
  assert(!shared.devDependencies["@voyd-lang/sdk"]);
  assert(!existsSync(join(root, "shared/render.mjs")));
  // Add a worktree after installation. Give each launcher a distinct result
  // so matching versions can't hide accidental use of a different tree.
  const linked = join(root, "linked tree");
  const unrelated = join(root, "checkout-copy");
  git("worktree", "add", "--quiet", "--detach", linked, "HEAD");
  git("init", "--quiet", unrelated);
  for (const [tree, expected] of [
    [checkout, "main"],
    [linked, "linked"],
    [unrelated, "42"],
  ]) {
    const bin = join(tree, "apps/cli/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "vt.js"),
      `console.log("${tree === checkout ? "main" : "linked"}");`,
    );
    const args = ["run", join(root, "global.wasm")];
    assert.equal(cli("vt", args, bin).toString().trim(), expected);
    assert.equal(cli("voyd", args, bin).toString().trim(), "42");
  }
  // Generating bindings must also work in the standalone CLI. Its Rust
  // templates cannot come from the checkout or the consuming application.
  writeFileSync(
    join(root, "format.voyd"),
    'use std::time::Time\n@external(id: "example:text/format@1")\npub fn format(text: String): Time -> String\n',
  );
  const generate = ["generate", "adapter", "format.voyd", "--out", "bindings"];
  cli("voyd", generate);
  cli("vt", [...generate, "--check"]);
  writeFileSync(join(root, "lookup.voyd"), capabilityProgram);
  const bindings = [
    "generate",
    "bindings",
    "lookup.voyd",
    "--out",
    "lookup.ts",
  ];
  cli("voyd", bindings);
  cli("vt", [...bindings, "--check"]);
  for (const name of ["voyd_adapter.rs", "voyd_wire.rs", "voyd_portable.rs"])
    assert(
      readFileSync(join(root, "bindings", name), "utf8").startsWith(
        "// Generated by voyd.",
      ),
    );
  assert.match(
    readFileSync(join(root, "bindings/interface.wit"), "utf8"),
    /resume-format: func/,
  );
  // The standalone CLI must package Jco and its compiler dependencies.
  const renderer = join(
    repoRoot,
    "packages/markdown/host/portable/renderer.wasm",
  );
  const bytes = readFileSync(renderer);
  const { core } = componentParts(bytes);
  writeFileSync(join(root, "renderer.core.wasm"), core);
  const build = [
    "build",
    "adapter",
    "renderer.core.wasm",
    "--out",
    "portable.wasm",
  ];
  cli("voyd", build);
  cli("vt", [...build, "--check"]);
  assert.deepEqual(readFileSync(join(root, "portable.wasm")), bytes);
  assert.deepEqual(
    readFileSync(join(root, "portable.wasm.mjs")),
    readFileSync(renderer + ".mjs"),
  );
}

function writeConsumers() {
  writeFileSync(
    join(root, "password.voyd"),
    `use pkg::auth::{ password, platform }
pub fn main(): platform::Password -> bool
  let verifier = password::hash("temporary fixture") ?? panic("hash")
  password::verify("temporary fixture", verifier) ?? false
`,
  );
  // A normal installation must use the shipped binding. Fail if the CLI
  // tries to load the authoring toolchain while running a Voyd program.
  writeFileSync(
    join(root, "prebuilt.mjs"),
    `import assert from "node:assert/strict";
import { registerHooks } from "node:module";

let prebuilt = false;
registerHooks({
  load(url, context, next) {
    if (url.includes("/@bytecodealliance/") || url.includes("/esbuild/"))
      throw new Error("Unexpected binding generation at runtime: " + url);
    if (url.endsWith("/host/portable/renderer.wasm.mjs")) prebuilt = true;
    return next(url, context);
  }
});
process.once("exit", () => assert(prebuilt, "Expected packaged Jco bindings"));
`,
  );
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
    `use pkg::markdown::{ to_static, StaticHtmlNode }

pub fn main() -> i32
  to_static("# Heading").len()

pub fn heading(title: String) -> String
  let nodes = to_static("# " + title)
  match nodes.get(0) ?? panic("missing heading")
    Text { value }: value
    Element: panic("expected a text node")
`,
  );
  writeFileSync(
    join(root, "browser.mts"),
    `import { createSdk, grant, ExecutionLimitError, UnhandledCapabilityError } from "@voyd-lang/sdk/browser";
import adapter from "@voyd-lang/markdown/adapter";
import { externals } from "@voyd-lang/markdown/grants";
import { Lookup, type LookupHandlers } from "./lookup.ts";

export async function render(source: string, files: Record<string, string>) {
  const sdk = createSdk();
  const result = await sdk.compile({ source, files, packages: { markdown: "markdown" } });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const title = "🐇é".repeat(12000);
  const sandbox = sdk.sandbox({ grants: [grant.external(externals.toStatic, adapter)] });
  const actual = await sandbox.run<string>(result, { entryName: "heading", args:[title] });
  if (actual !== title) throw new Error("Corrupt multi-page component transfer");
  const lookup = await sdk.compile({source: ${JSON.stringify(capabilityProgram)}});
  if (!lookup.success) throw new Error(JSON.stringify(lookup.diagnostics));
  const handlers: LookupHandlers = { getByName: name => name.toUpperCase(), getById: id => String(id) };
  const one = sdk.sandbox({grants: [Lookup.getById(handlers.getById)]});
  if ((await one.inspect(lookup,{entryName:"by_name"})).missing.length !== 1) throw new Error("Wrong grant scope");
  await one.run(lookup,{ entryName:"by_name" }).then(
    () => { throw new Error("Unapproved overload ran"); },
    error => { if (!(error instanceof UnhandledCapabilityError)) throw error; },
  );
  const both = grant.capability(Lookup,handlers);
  if (await lookup.run({ entryName:"by_id", grants:[both] }) !== "42") throw new Error("Wrong id");
  if (typeof Worker !== "undefined") {
    const heading = result.run({
      entryName:"heading",args:[title],grants:[grant.external(externals.toStatic,adapter)],
      limits: {timeoutMs:5000},
    });
    if (typeof SharedArrayBuffer === "function") {
      if (await heading !== title) throw new Error("Corrupt synchronous adapter reply");
    } else {
      await heading.then(
        () => { throw new Error("Unexpected in-process fallback"); },
        error => { if (!/SharedArrayBuffer/.test(error.message)) throw error; },
      );
    }
    const isolated = sdk.sandbox({ grants: [both], limits: { timeoutMs: 5000 } });
    if (await isolated.run(lookup, { entryName:"by_name" }) !== "VOYD") throw new Error("Wrong worker result");
    await lookup.run({ entryName:"spin", limits:{timeoutMs:200} }).then(
      () => { throw new Error("Expected a deadline"); },
      error => { if (!(error instanceof ExecutionLimitError)) throw error; },
    );
  }
  return sandbox.run<number>(result,{ entryName: "main" });
}
`,
  );
  // Vite resolves these published assets without any workspace aliases.
  writeFileSync(
    join(root, "selfhost.mts"),
    `import { createSelfHostedCompiler } from "@voyd-lang/sdk/selfhost/browser";
import { loadAnalysis } from "@voyd-lang/sdk/analysis/browser";
import analysisUrl from "@voyd-lang/sdk/selfhost/analysis.wasm?url";
import compilerUrl from "@voyd-lang/sdk/selfhost/compiler.wasm?url";
import runtimeUrl from "@voyd-lang/sdk/selfhost/runtime.wasm?url";
import sources from "@voyd-lang/sdk/selfhost/sources.json";

const read = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
export async function rebuild() {
  const editor = (await loadAnalysis(analysisUrl)).createAnalysisSession();
  const entryPath = "/src/main.voyd";
  const text = "/// 🪐\\nfn next(n: i32) -> i32 = n + 1\\npub fn main() -> i32 = next(41)";
  for (const source of [text, text.replace("41","40")]) {
    const result = editor.analyze({ entryPath, source });
    const use = result.references.find(ref => ref.span.start === source.lastIndexOf("next"));
    if (result.diagnostics.length || use?.definition.start !== source.indexOf("next"))
      throw new Error("Incorrect browser navigation");
  }
  const [compiler, runtime] = await Promise.all([read(compilerUrl), read(runtimeUrl)]);
  const sdk = createSelfHostedCompiler({ compiler, runtime });
  const result = await sdk.compile({ ...sources, optimizationLevel: "voyd" });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const program = await sdk.compile({
    source: "pub fn main(n: i32) -> i32 = [n, 2].at(0) + 2",
    optimizationLevel: "release",
  });
  if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
  if (await program.run({ entryName: "main", args: [40] }) !== 42)
    throw new Error("Wrong result from browser post-link output");
  return result.wasm.length === compiler.length && result.wasm.every((byte,i) => compiler[i] === byte);
}
`,
  );
  writeFileSync(
    join(root, "rebuild.mjs"),
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import sources from "@voyd-lang/sdk/selfhost/sources.json" with { type: "json" };

const compiler = await loadSelfHostedCompiler();
const result = await compiler.compile(sources);
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const file = new URL(import.meta.resolve("@voyd-lang/sdk/selfhost/compiler.wasm"));
assert(readFileSync(file).equals(result.wasm), "Installed SDK produced a different compiler");
`,
  );
  writeFileSync(
    join(root, "editor.mts"),
    `import assert from "node:assert/strict";
import { resolve } from "node:path";
import { analyze, createAnalysisSession } from "@voyd-lang/sdk/analysis";
import { Workspace, toFileUri, definitionsAtPosition } from "@voyd-lang/language-server";

const entryPath = resolve("editor.voyd").replaceAll("\\\\", "/");
const uri = toFileUri(entryPath);
const text = "fn next(n: i32) -> i32 = n + 1\\npub fn main() -> i32 = next(41)";
const project = createAnalysisSession();
const workspace = new Workspace();
for (const source of [text, text.replace("41","40")]) {
  const snapshot = project.analyze({entryPath,source});
  assert.deepEqual(snapshot,analyze({entryPath,source}));
  workspace.update(uri, source);
  const analysis = workspace.project(uri);
  assert.deepEqual(analysis.diagnostics, []);
  const position = analysis.documents.get(entryPath)!.positionAt(source.lastIndexOf("next"));
  const [definition] = definitionsAtPosition({analysis,uri,position});
  assert.deepEqual(definition?.range.start,{line:0,character:3});
}
workspace.close(uri);
`,
  );
  writeFileSync(
    join(root, "consumer.mts"),
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSdk, grant, loadVoydPackageAdapters } from "@voyd-lang/sdk";
import { Lookup } from "./lookup.ts";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { generateBindings } from "@voyd-lang/sdk/bindings";
import { parse } from "@voyd-lang/sdk/compiler";
import { createSdk as createDeno } from "@voyd-lang/sdk/deno";
import { generateDocumentation } from "@voyd-lang/sdk/doc-generation";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { render } from "./browser.mts";
import { passwordGrant } from "@voyd-lang/sdk/auth";
import { browserAuthenticator } from "@voyd-lang/sdk/auth/browser";

assert.equal(browserAuthenticator().id,"voyd.auth.authenticator");
const verifier = await createSdk().compile({entryPath:"password.voyd"});
if (!verifier.success) throw new Error(JSON.stringify(verifier.diagnostics));
assert.equal(await verifier.run({ entryName:"main",grants:[passwordGrant()] }),true);

const entryPath = "main.voyd";
const source = readFileSync(entryPath, "utf8");
assert.ok(parse({ file: entryPath, source }).declarations.length);
assert.deepEqual((await generateDocumentation({ entryPath })).diagnostics, []);
const result = await createSdk().compile({ entryPath, optimize: true });
if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
const wasm = result.wasm;
const adapters = await loadVoydPackageAdapters({ wasm, interfaceIds: ["${renderer}"] });
const grants = adapters.map(adapter=>grant.adapter(adapter));
assert.equal(await runWasm({ entryName: "main", wasm, grants }), 2);
const guest = await loadSelfHostedCompiler();
const compiled = await guest.compile({ entryPath, optimize: true, instrument: true });
if (!compiled.success) throw new Error(JSON.stringify(compiled.diagnostics));
assert.equal((await compiled.measure({ entryName: "main", grants })).value, 2);
assert.equal(await createDeno().run({ entryName: "main", wasm, grants }), 2);
assert.equal(await createSdk().run({entryName:"main",wasm,grants,limits:{timeoutMs:5000}}),2);
const lookup = await createSdk().compile({entryPath:"lookup.voyd"});
if (!lookup.success) throw new Error(JSON.stringify(lookup.diagnostics));
assert.equal(generateBindings(lookup),readFileSync("lookup.ts","utf8"));
assert.equal(await lookup.run({entryName:"by_name",grants:[Lookup.getByName(name=>name.toUpperCase())]}),"VOYD");
if (false) {
  // @ts-expect-error The id overload takes a bigint.
  Lookup.getById((name: string) => name);
  // @ts-expect-error A whole capability needs both overloads.
  grant.capability(Lookup, {getByName: (name: string) => name});
  // @ts-expect-error The continuation must receive a string.
  grant.handler(Lookup.getById, (control, id) => control.resume(id));
}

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
  const run = (...args) =>
    execFileSync(
      process.execPath,
      [
        ...(args[0] === "run" ? ["--import", "./prebuilt.mjs"] : []),
        "--import",
        join(repoRoot, "scripts/testing/selfhost-only.mjs"),
        cli,
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: "pipe" },
    );
  assert.throws(
    () => run("check", "main.voyd", "--compiler", "bootstrap"),
    /bootstrap option has been retired/,
  );
  run("build", "password.voyd", "--out", "password.wasm");
  const verified = execFileSync(
    process.execPath,
    [cli, "run", "password.wasm", "--grant", "auth.password"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(verified.trim(), "true");
  const output = run("run", "main.voyd", "--grant", "adapter:" + renderer);
  assert.equal(output.trim(), "2");
  assert.equal(
    run(
      "run",
      "main.voyd",
      "--opt-level",
      "voyd",
      "--grant",
      "adapter:" + renderer,
    ).trim(),
    "2",
  );
  run("doc", "main.voyd", "--format", "json", "--out", "api.json");
  const api = JSON.parse(readFileSync(join(root, "api.json"), "utf8"));
  assert(api.modules[0].items.some((item) => item.name === "main"));
  const typescript = join(repoRoot, "node_modules/typescript/bin/tsc");
  const typeRoots = join(repoRoot, "node_modules/@types");
  const options = { cwd: root, stdio: "inherit" };
  execFileSync(
    process.execPath,
    [
      "--import",
      join(repoRoot, "scripts/testing/selfhost-only.mjs"),
      "editor.mts",
    ],
    options,
  );
  execFileSync(
    process.execPath,
    [
      "--import",
      join(repoRoot, "scripts/testing/selfhost-only.mjs"),
      "rebuild.mjs",
    ],
    options,
  );
  console.log(
    "Rebuilt the installed SDK compiler from its packaged Voyd sources.",
  );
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
      "editor.mts",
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
      /@voyd-lang\/markdown\/dist\/host\/node\/adapter\.js/,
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
      lib: {
        entry: {
          browser: join(root, "browser.mts"),
          selfhost: join(root, "selfhost.mts"),
        },
        formats: ["es"],
      },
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
  const modules = chunks.flatMap((chunk) => Object.keys(chunk.modules));
  assert(modules.some((m) => m.endsWith("/host/portable/renderer.wasm.mjs")));
  assert(!modules.some((m) => m.includes("/@bytecodealliance/")));
  assert(!modules.some((m) => m.includes("/@voyd-lang/compiler/")));
  const selfhost = chunks.find(
    (chunk) => chunk.isEntry && chunk.exports.includes("rebuild"),
  );
  assert(selfhost, "Missing self-hosted compiler entry");
  if (process.env.VOYD_BROWSER_TEST === "1")
    await checkChromium(entry, chunks, selfhost);
}

async function checkChromium(entry, chunks, selfhost) {
  const { launchChromium } = await import("./headless-chromium.mjs");
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    const origin = "https://voyd-distribution.test/";
    // Serve only the emitted chunks to a fresh browser context, without
    // starting an HTTP server or making any network requests.
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === origin || url === origin + "isolated")
        return route.fulfill({
          headers:
            url === origin
              ? {}
              : {
                  "Cross-Origin-Opener-Policy": "same-origin",
                  "Cross-Origin-Embedder-Policy": "require-corp",
                },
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
    for (const isolated of [false, true]) {
      await page.goto(isolated ? origin + "isolated" : origin);
      assert.equal(
        await page.evaluate(() => globalThis.crossOriginIsolated),
        isolated,
      );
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
    }
    const identical = await page.evaluate(
      async (url) => (await import(url)).rebuild(),
      origin + selfhost.fileName,
    );
    assert(identical, "Chromium produced a different compiler");
    console.log(
      "Verified the browser SDK, Markdown adapter and compiler fixed point in Chromium.",
    );
  } finally {
    await browser.close();
  }
}
