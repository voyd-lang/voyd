import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "../../../..");
const dist = process.env.VOYD_CLI_E2E_RUNTIME === "dist";
const launcher = join(repo, "apps/cli/bin", dist ? "voyd.js" : "vt.js");
const cwd = mkdtempSync(join(tmpdir(), "voyd-cli-e2e-"));
const native = join(repo, "tests/conformance/acceptance/language.voyd");

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const cli = (args: string[], expected = 0, input?: string) => {
  const result = spawnSync(process.execPath, [launcher, ...args], {
    cwd,
    input,
    timeout: 45_000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      VOYD_DEV: "0",
      VOYD_USE_SRC: dist ? "0" : "1",
      VOYD_USE_DIST: dist ? "1" : "0",
    },
  });
  if (result.error) throw result.error;
  const stderr = result.stderr.toString();
  expect(result.status, stderr || result.stdout.toString().slice(-500)).toBe(
    expected,
  );
  return { stdout: result.stdout.toString(), stderr, bytes: result.stdout };
};

describe(`${dist ? "built" : "source"} CLI`, () => {
  it("prints derived methods with labels, explicit specialization and ordinary effects", () => {
    const input = join(repo, "tests/conformance/cases/derivations/main.voyd");
    const { stdout } = cli(["expand", input]);
    expect(stdout).toContain("derived by src::library::Messages");
    expect(stdout).toContain("fn delete(): Post<Msg> -> void");
    expect(stdout).toContain(
      "fn selected({ id: i32, title: String }): Post<Msg> -> void",
    );
    expect(stdout).toContain("post<Msg>(Msg::Selected { id, title })");
    expect(stdout).toContain("title arg_1: String");
    expect(stdout).toContain("build(id: id, title: arg_1, flag: flag)");
    expect(stdout).toContain(
      "impl<A: Debug, B: Debug, Phantom> Debug for Pair<A, B, Phantom>",
    );
    expect(stdout).not.toMatch(/\$params|\$args|::derive\d/);
  });

  it("generates a capability-only package in one pass and detects stale grant bindings", () => {
    const input = join(cwd, "database.voyd");
    const out = join(cwd, "database.ts");
    writeFileSync(
      input,
      `@capability(id:"sample.database")
pub trait Database
  @operation(id:".by_id")
  fn lookup(self, user: i64) -> String
  @operation(id:".by_key")
  fn lookup(self, user: String) -> String
@external(id:"demo:internal/api@1")
fn hidden() -> i32
pub fn unrelated() -> i32 = hidden()`,
    );
    const args = ["generate", "bindings", input, "--out", out];
    cli(args);
    const generated = readFileSync(out, "utf8");
    expect(generated).toContain(
      '["lookupById"]: defineOperation<[user: bigint], string>',
    );
    expect(generated).toContain(
      '["lookupByKey"]: defineOperation<[user: string], string>',
    );
    expect(generated).not.toContain("demo:internal");
    writeFileSync(out, generated + "// changed");
    expect(cli([...args, "--check"], 1).stderr).toContain(
      "stale generated file",
    );
    expect(readFileSync(out, "utf8")).toContain("// changed");
  });

  it("discovers every native title once, runs it, and emits a machine-readable summary", () => {
    const names = [
      ...readFileSync(native, "utf8").matchAll(/^test "([^"]+)"$/gm),
    ].map((match) => match[1]);
    const result = cli([
      "test",
      native,
      "--reporter",
      "json",
      "--fail-empty-tests",
    ]);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      total: names.length,
      passed: names.length,
      failed: 0,
    });
    expect(
      report.results.map(({ title }: { title: string }) => title).sort(),
    ).toEqual(names.sort());
    expect(
      report.results.every(
        ({ status }: { status: string }) => status === "passed",
      ),
    ).toBe(true);
  });

  it("reports the assertion's exact position and a failing exit code for one optimized test", () => {
    const source = readFileSync(native, "utf8");
    const title = /^test "([^"]+)"$/m.exec(source)![1]!;
    const broken = source.replace(/^  assert\(.+\)$/m, "  assert(false)");
    const line = broken
      .slice(0, broken.indexOf("  assert(false)"))
      .split("\n").length;
    const file = join(cwd, "broken.voyd");
    writeFileSync(file, broken);
    const result = cli(["test", file, "--exact", title, "--opt", "--debug"], 1);
    expect(result.stderr).toContain("FAIL " + title);
    expect(result.stderr).toContain(`${file}:${line}:3`);
    expect(result.stderr).toContain("assert(false)");
    expect(result.stderr).toContain("(" + file + ":" + line + ":3)");
    expect(result.stdout).toContain("passed 0, failed 1 (1 total)");
  });

  it("transmits a raw Wasm stream and invokes a named entry with JSON arguments", () => {
    const source = join(cwd, "multiply.voyd");
    const binary = join(cwd, "multiply.wasm");
    writeFileSync(
      source,
      `pub fn product(a: i32, b: i32) -> i32 = a * b

type Packet = { id: i64, label: String, data: Bytes }
pub fn carry(packet: Packet) -> Packet = packet
`,
    );
    const { bytes } = cli(["build", source, "--opt", "--out", "-"]);
    expect(WebAssembly.validate(Uint8Array.from(bytes))).toBe(true);
    writeFileSync(binary, bytes);
    expect(
      cli([
        "run",
        binary,
        "--entry",
        "product",
        "--args",
        "[6,7]",
      ]).stdout.trim(),
    ).toBe("42");
    const packet = {
      id: "9223372036854775807",
      label: "9223372036854775807",
      data: "AP8=",
    };
    const result = cli([
      "run",
      binary,
      "--entry",
      "carry",
      "--args",
      JSON.stringify([packet]),
    ]);
    expect(JSON.parse(result.stdout)).toEqual(packet);
  });

  it("selects storage separately from operation grants and keeps secrets out of parser errors", () => {
    const source = join(cwd, "storage.voyd");
    const binary = join(cwd, "storage.wasm");
    const store = join(cwd, "storage.json");
    writeFileSync(
      source,
      `use std::storage
pub fn main(): storage::PersistentStorage -> Result<Optional<String>, storage::StorageError>
  let theme = storage::persistent<String>("theme")
  let _ = theme.set("dark")?
  theme.get()

test "write a preference"
  match main()
    Ok { value }: assert((value ?? "") == "dark")
    Err: assert(false)

test "start with fresh memory"
  match storage::persistent<String>("theme").get()
    Ok { value }: assert((value ?? "") == "")
    Err: assert(false)
`,
    );
    cli(["build", source, "--out", binary]);
    const read = ["--grant", "storage.persistent.read"];
    const use = ["--grant", "storage.persistent"];
    const run = ["run", binary, "--storage", store];
    expect(cli(["inspect", binary, ...use]).stdout).toContain(
      "GRANTED  voyd.std.storage.persistent.get",
    );
    expect(cli(["run", binary, ...use], 1).stderr).toContain("--storage");
    writeFileSync(
      store,
      '{"provider":"memory","namespace":"app","collections":[]}',
    );
    expect(cli([...run, ...read], 1).stderr).toContain(
      "--grant storage.persistent.set",
    );
    expect(JSON.parse(cli([...run, ...use]).stdout)).toEqual({
      $variant: "Ok",
      value: { $variant: "Some", value: "dark" },
    });
    expect(cli(["test", source, "--storage", store, ...use]).stdout).toContain(
      "passed 2, failed 0",
    );
    const provider = join(cwd, "node_modules", "demo-db");
    mkdirSync(provider, { recursive: true });
    symlinkSync(
      join(repo, "node_modules", "@voyd-lang"),
      join(cwd, "node_modules", "@voyd-lang"),
      "junction",
    );
    writeFileSync(
      join(provider, "package.json"),
      JSON.stringify({
        name: "demo-db",
        type: "module",
        exports: { "./backend": "./backend.js" },
        voyd: { storage: { abi: 1, node: "./backend" } },
      }),
    );
    writeFileSync(
      join(provider, "backend.js"),
      `
      import { memoryStorage } from "@voyd-lang/sdk/storage";
      export default function open(options) {
        if (options.namespace !== "app") throw new Error("Wrong storage namespace");
        return memoryStorage(options);
      }
    `,
    );
    writeFileSync(
      store,
      '{"provider":"package:demo-db","namespace":"app","collections":[]}',
    );
    expect(JSON.parse(cli([...run, ...use]).stdout)).toMatchObject({
      value: { value: "dark" },
    });
    expect(cli([...run, ...read], 1).stderr).toContain(
      "--grant storage.persistent.set",
    );
    writeFileSync(
      store,
      '{"provider":"package:../demo-db","namespace":"app","collections":[]}',
    );
    expect(cli([...run, ...use], 1).stderr).toContain(
      "installed storage package name",
    );
    const config = join(cwd, "auth.json");
    writeFileSync(
      config,
      '{"path":"db","oidc":{"secret":"PRIVATE","secret":"PRIVATE"}}',
    );
    const denied = cli(["serve", binary, "--auth", config, "--debug"], 1);
    expect(denied.stderr).toContain("Invalid authentication configuration");
    expect(denied.stderr).not.toContain("PRIVATE");
    writeFileSync(
      store,
      '{"provider":"lmdb","namespace":"app","collections":[],"path":"./db"}',
    );
    writeFileSync(config, '{"path":"db"}');
    const overlap = cli(
      ["serve", binary, "--auth", config, "--storage", store, ...use],
      1,
    );
    expect(overlap.stderr).toContain("separate directories");
    const web = join(cwd, "web.json");
    writeFileSync(web, '{"headers":["Set-Cookie"]}');
    expect(cli(["serve", binary, "--web", web], 1).stderr).toMatch(/reserved/i);
  });

  it("prevents implicit adapter grants and supports source-root package search paths", () => {
    const root = join(cwd, "reader");
    const provider = join(root, "node_modules", "lowercase");
    const src = join(root, "src");
    const pkg = join(root, "packages", "format");
    for (const dir of [src, pkg, provider]) mkdirSync(dir, { recursive: true });
    const id = "demo:text/case@1";
    writeFileSync(
      join(pkg, "pkg.voyd"),
      `@external(id: "${id}")\npub fn lower(value: String) -> String\n`,
    );
    writeFileSync(
      join(src, "main.voyd"),
      'use pkg::format::lower\npub fn main() -> String = lower("HELLO")\ntest "only arithmetic"\n  assert(1 + 1 == 2)\ntest "formatting"\n  assert(main() == "hello")\n',
    );
    writeFileSync(
      join(provider, "package.json"),
      JSON.stringify({
        name: "lowercase",
        type: "module",
        exports: { "./adapter": "./adapter.js" },
        voyd: { adapter: { abi: 1, interfaces: [id], default: "./adapter" } },
      }),
    );
    const args = ["run", root, "--pkg-dir", "../packages"];
    const denied = cli(args, 1);
    expect(denied.stderr).toContain("UnhandledCapabilityError");
    expect(denied.stderr).toContain("--grant external:" + id + "::lower");
    const policy = join(root, "policy.json");
    const permission = (name: string) =>
      writeFileSync(
        policy,
        JSON.stringify({
          grants: [
            {
              kind: "external",
              external: id + "::lower",
              provider: name,
            },
          ],
        }),
      );
    // The provider has metadata but no implementation file yet. Inspection
    // and a rejected provider pin must both finish without importing it.
    permission("wrong-provider");
    expect(cli([...args, "--grants", policy], 1).stderr).toContain(
      "Expected provider wrong-provider",
    );
    permission("lowercase");
    const report = cli([
      "inspect",
      root,
      "--pkg-dir",
      "../packages",
      "--entry",
      "main",
      "--grants",
      policy,
      "--json",
    ]);
    expect(JSON.parse(report.stdout)).toMatchObject({
      scope: "entry",
      providers: { [id]: "lowercase" },
      unresolved: [],
      missing: [],
    });
    const selected = cli([
      "test",
      root,
      "--pkg-dir",
      "../packages",
      "--exact",
      "only arithmetic",
      "--grant",
      "adapter:" + id,
    ]);
    expect(selected.stdout).toContain("PASS only arithmetic");
    const out = join(root, "bindings");
    cli(["generate", "adapter", pkg, "--out", out]);
    const contract = readFileSync(join(out, "contract.json"), "utf8");
    expect(readFileSync(join(out, "grants.ts"), "utf8")).toContain(
      '["lower"]: contract.functions[0]',
    );
    expect(readFileSync(join(out, "interface.wit"), "utf8")).toContain(
      "lower: func(arg0: string) -> result<string, string>",
    );
    // Registry generation reads manifest metadata only. The adapter module
    // does not exist yet, so an accidental import would fail this command.
    const registry = join(out, "registry.ts");
    cli([
      "generate",
      "registry",
      root,
      "--pkg-dir",
      "../packages",
      "--out",
      registry,
    ]);
    expect(readFileSync(registry, "utf8")).toContain('"lowercase/adapter"');
    writeFileSync(
      join(provider, "adapter.js"),
      `export default {
      kind: "voyd-package-adapter", contract: ${contract},
      implementation: { "${id}": { lower: (value) => value.toLowerCase() } }
    };`,
    );
    expect(cli([...args, "--grants", policy]).stdout.trim()).toBe("hello");
  });

  it("builds static files with separate listing, reading, creation and writing grants", () => {
    const example = join(repo, "examples/static-files/main.voyd");
    const wasm = join(cwd, "static-files.wasm");
    cli(["build", example, "--out", wasm]);
    const run = ["run", wasm];
    expect(cli(run, 1).stderr).toContain("--grant fs.read_dir:<relative-path>");
    const grants = [
      "--grant",
      "fs.read_dir:public",
      "--grant",
      "fs.read_file:dist/*",
      "--grant",
      "fs.read:content",
      "--grant",
      "fs.create_dir:dist",
      "--grant",
      "fs.write_file:dist/*.html",
    ];
    const inspection = cli([
      "inspect",
      wasm,
      "--entry",
      "main",
      "--json",
      ...grants.slice(0, -2),
    ]);
    expect(JSON.parse(inspection.stdout).missing).toEqual([
      { kind: "operation", id: "voyd.std.fs.write", reason: "missing" },
    ]);
    const hints = cli([
      "inspect",
      wasm,
      "--entry",
      "main",
      ...grants.slice(0, -2),
    ]).stdout;
    expect(hints).toContain("--grant fs.write_file:<relative-path>");
    expect(hints).toContain("Also included in fs.write, fs");
    expect(hints).toContain("Paths  dist/*");
    const build = () => JSON.parse(cli([...run, ...grants]).stdout);
    expect(build()).toMatchObject({
      $variant: "Err",
      error: { code: "ENOENT" },
    });
    const content = join(cwd, "content");
    mkdirSync(join(content, "folder.md"), { recursive: true });
    writeFileSync(join(content, "index.md"), "Hello");
    writeFileSync(join(content, "about.md"), "é");
    writeFileSync(join(content, "notes.txt"), "ignored");
    symlinkSync("../static-files.wasm", join(content, "link.md"));
    expect(build()).toEqual({ $variant: "Ok", value: 2 });
    const out = join(cwd, "dist");
    expect(readdirSync(out).sort()).toEqual(["about.html", "index.html"]);
    expect(readFileSync(join(out, "about.html"), "utf8")).toContain(
      "Read 2 bytes",
    );
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain(
      "Read 5 bytes",
    );
    rmSync(join(out, "about.html"));
    symlinkSync("../content/index.md", join(out, "about.html"));
    expect(build()).toMatchObject({
      $variant: "Err",
      error: { code: "EACCES" },
    });
    expect(readFileSync(join(content, "index.md"), "utf8")).toBe("Hello");
  });

  it("inspects and enforces file changes independently of ordinary writes", () => {
    const input = join(cwd, "changes.voyd");
    const wasm = join(cwd, "changes.wasm");
    writeFileSync(
      input,
      `use std::fs
pub fn main(): fs::Write -> Result<Unit, fs::IoError>
  fs::rename("site/new", to: "site/page")?
  fs::remove_file("site/old")?
  fs::remove_dir("site/empty")`,
    );
    cli(["build", input, "-o", "--out", wasm]);
    const flags = [
      "--grant",
      "fs.write_file:site/*",
      "--grant",
      "fs.remove_file:site/*",
    ];
    const inspected = cli([
      "inspect",
      wasm,
      "--entry",
      "main",
      "--json",
      ...flags,
    ]);
    expect(
      JSON.parse(inspected.stdout)
        .missing.map(({ id }: { id: string }) => id)
        .sort(),
    ).toEqual(["voyd.std.fs.remove_dir", "voyd.std.fs.rename"]);
    const run = ["run", wasm, ...flags];
    expect(cli(run, 1).stderr).toContain("--grant fs.rename:<relative-path>");
    expect(readdirSync(cwd)).not.toContain("site");
    const folder = join(cwd, "site");
    mkdirSync(join(folder, "empty"), { recursive: true });
    writeFileSync(join(folder, "old"), "old");
    writeFileSync(join(folder, "new"), "fresh");
    const allowed = [
      ...run,
      "--grant",
      "fs.rename:site/*",
      "--grant",
      "fs.remove_dir:site/*",
    ];
    expect(JSON.parse(cli(allowed).stdout)).toEqual({
      $variant: "Ok",
      value: {},
    });
    expect(readdirSync(folder)).toEqual(["page"]);
    expect(readFileSync(join(folder, "page"), "utf8")).toBe("fresh");
  });

  it("keeps text, structured logs and explicit process status independent", () => {
    const file = join(repo, "examples/diagnostics.voyd");
    const wasm = cli(["build", file]).stdout.trim();
    const output = ["run", wasm, "--grant", "output"];
    expect(cli(output, 1).stderr).toContain("--grant log");
    const logs = [...output, "--grant", "log"];
    expect(cli(logs)).toMatchObject({
      stdout: "Ready\n",
      stderr: "[info] Server started\n",
    });
    const invalid = [...logs, "--entry", "invalid"];
    expect(cli(invalid, 1).stderr).toContain("--grant stderr");
    const streams = [...invalid, "--grant", "stderr"];
    expect(cli(streams, 1).stderr).toContain("--grant process.exit");
    const allowed = [...streams, "--grant", "exit"];
    const limited = cli(
      [...allowed, "--log-level", "error", "--max-output-bytes", "20"],
      1,
    );
    expect(limited.stderr).toContain("maxOutputBytes");
    expect(limited.stderr).not.toContain("Invalid argument\n");
    expect(cli([...allowed, "--log-level", "warn"], 2)).toMatchObject({
      stdout: "",
      stderr:
        "[warn] Using defaults\nInvalid argument\n[error] Invalid configuration\n",
    });
    expect(
      cli([...allowed, "--log-level", "error", "--timeout-ms", "5000"], 2),
    ).toMatchObject({
      stdout: "",
      stderr: "Invalid argument\n[error] Invalid configuration\n",
    });
    expect(cli([...logs, "--log-level", "debug"]).stderr).toBe(
      "[debug] Reading configuration\n[info] Server started\n",
    );
  });

  it("separates granted line I/O from machine-readable measurement output", () => {
    const file = join(cwd, "lines.voyd");
    writeFileSync(
      file,
      `use std::input
use std::time

pub fn main(): (input::Input, output::Output, time::Sleep) -> void
  let first = input::read_line() ?? "missing"
  let second = input::read_line() ?? "missing"
  let third = input::read_line() ?? "missing"
  time::sleep(1i64)
  print("lines \${first}:\${second}:\${third}")
`,
    );
    const denied = cli(["run", file], 1);
    expect(denied.stderr).toContain("Input::read_line()");
    expect(denied.stderr).toContain("--grant input");
    const wasm = cli(["build", file]).stdout.trim();
    const report = JSON.parse(
      cli([
        "inspect",
        wasm,
        "--json",
        "--entry",
        "main",
        "--grant",
        "time.sleep",
        "--grant",
        "input",
      ]).stdout,
    );
    expect(report.missing).toEqual([
      { kind: "operation", id: "voyd.std.output.write", reason: "missing" },
    ]);
    const measured = cli(
      [
        "run",
        file,
        "--measure",
        "--grant",
        "output",
        "--grant",
        "input",
        "--grant",
        "time.sleep",
      ],
      0,
      "reader\r\n\n",
    );
    expect(JSON.parse(measured.stdout).peakLiveFrames).toBeGreaterThan(0);
    expect(measured.stderr).toContain("lines reader::missing\n");
  });

  it("builds linked static pages from the generated VX starter without a browser runtime", () => {
    const app = join(cwd, "journal");
    cli([
      "bootstrap",
      app,
      "--template",
      "vx-static",
      ...(dist ? ["--published"] : []),
    ]);
    const { devDependencies, scripts } = JSON.parse(
      readFileSync(join(app, "package.json"), "utf8"),
    );
    expect(devDependencies["@voyd-lang/cli"]).toMatch(dist ? /^\^/ : /^file:/);
    for (const name of ["@voyd-lang/sdk", "@voyd-lang/vx-dom", "tsx"]) {
      expect(devDependencies).not.toHaveProperty(name);
    }
    expect(scripts.compile).toMatch(dist ? /^voyd / : /^vt /);
    expect(scripts.pages).toContain("--grants grants.json#dev");
    expect(scripts.build).toContain("--grants grants.json#build");
    expect(scripts.test).toContain("--grants grants.json#test");
    expect(readdirSync(app)).not.toContain("render.mjs");
    expect(readdirSync(app)).not.toContain("index.html");

    // Run the starter's own build offline against this checkout's installed packages.
    symlinkSync(
      join(repo, "node_modules"),
      join(app, "node_modules"),
      "junction",
    );
    const npm = process.env.npm_execpath;
    const script = (name: string, expected = 0) => {
      const { status, stderr } = spawnSync(
        npm ? process.execPath : "npm",
        [...(npm ? [npm] : []), "run", name],
        { cwd: app, timeout: 45_000, encoding: "utf8" },
      );
      expect(status, stderr).toBe(expected);
      return stderr;
    };
    script("test");
    script("build");
    const output = join(app, "dist");
    expect(readdirSync(output).sort()).toEqual([
      ".voyd-pages",
      "driftwood.html",
      "first-ferry.html",
      "index.html",
      "style.css",
    ]);
    const css = readFileSync(join(output, "style.css"), "utf8");
    expect(css).toContain(".text-orange-800");
    expect(css).toContain(".prose-lg");
    const index = readFileSync(join(output, "index.html"), "utf8");
    expect(index).toContain("<title>Salt &amp; Pine</title>");
    expect(index).toContain('<a href="first-ferry.html">The first ferry</a>');
    expect(index).not.toContain("<script");
    const post = readFileSync(join(output, "first-ferry.html"), "utf8");
    expect(post).toContain("<h1>The first ferry</h1>");
    expect(post).toContain('href="index.html"');
    expect(index.startsWith('<!doctype html><html lang="en">')).toBe(true);
    const source = join(app, "src/journal.voyd");
    const original = readFileSync(source, "utf8");
    // A failed render must leave even obsolete routes from the good build live.
    const dev = join(app, ".voyd-dev");
    script("pages");
    const home = () => readFileSync(join(dev, "index.html"), "utf8");
    expect(home()).toBe(index);
    const edited = original.replace('"driftwood"', '"tideline"');
    writeFileSync(
      source,
      edited.replace('href="style.css"', 'href="javascript:bad"'),
    );
    expect(script("pages", 1)).toContain("unsupported link protocol");
    expect(home()).toBe(index);
    expect(readdirSync(dev)).toContain("driftwood.html");
    writeFileSync(source, edited);
    writeFileSync(join(dev, "tideline.html"), "private");
    expect(script("pages", 1)).toContain("Refusing to overwrite");
    expect(readFileSync(join(dev, "tideline.html"), "utf8")).toBe("private");
    expect(home()).toBe(index);
    const assets = join(app, "public");
    mkdirSync(assets);
    writeFileSync(join(assets, "Index.HTML"), "conflict");
    expect(script("build", 1)).toContain("Reserved output name in public/");
    expect(readFileSync(join(output, "index.html"), "utf8")).toBe(index);
    rmSync(join(assets, "Index.HTML"));
    writeFileSync(join(assets, "icon.svg"), "<svg/>");
    writeFileSync(join(output, "unrelated.html"), "keep");
    writeFileSync(join(output, "image.png"), "asset");
    script("build");
    expect(readdirSync(output)).not.toContain("driftwood.html");
    expect(readdirSync(output)).toContain("tideline.html");
    expect(readFileSync(join(output, "icon.svg"), "utf8")).toBe("<svg/>");
    expect(readFileSync(join(output, "image.png"), "utf8")).toBe("asset");
    expect(readFileSync(join(output, "unrelated.html"), "utf8")).toBe("keep");
    expect(readFileSync(join(output, ".voyd-pages"), "utf8")).not.toContain(
      "driftwood.html",
    );
  });

  it("runs a fresh starter with an explicit stdout grant and displays source diagnostics", () => {
    const app = join(cwd, "starter");
    cli(["bootstrap", app, "--template", "console"]);
    expect(cli(["run", app, "--grant", "output"]).stdout).toBe(
      "Hello, Voyd!\n",
    );
    const file = join(app, "src", "main.voyd");
    writeFileSync(
      file,
      "pub fn main() -> i32\n  let count: i32 = false\n  count\n",
    );
    const result = cli(["check", file], 1);
    expect(result.stderr).toContain(`${file}:2:`);
    expect(result.stderr).toContain("let count: i32 = false");
    expect(result.stderr).toContain("^");
    expect(result.stdout).toBe("");
  });
});
