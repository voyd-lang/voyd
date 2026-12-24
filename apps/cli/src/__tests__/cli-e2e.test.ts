import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "../../../..");
const dist = process.env.VOYD_CLI_E2E_RUNTIME === "dist";
const launcher = join(repo, "apps/cli/bin", dist ? "voyd.js" : "vt.js");
const cwd = mkdtempSync(join(tmpdir(), "voyd-cli-e2e-"));
const native = join(repo, "voyd-rewrite/language.voyd");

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
  it("discovers every native title once, runs it, and emits a machine-readable summary", () => {
    const names = [
      ...readFileSync(native, "utf8").matchAll(/^test "([^"]+)":/gm),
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
    const title = /^test "([^"]+)":/m.exec(source)![1]!;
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
    const { bytes } = cli(["--emit-wasm", "--opt", source]);
    expect(WebAssembly.validate(Uint8Array.from(bytes))).toBe(true);
    writeFileSync(binary, bytes);
    expect(
      cli([
        "--run-wasm",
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
      "--run-wasm",
      binary,
      "--entry",
      "carry",
      "--args",
      JSON.stringify([packet]),
    ]);
    expect(JSON.parse(result.stdout)).toEqual(packet);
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
      'use pkg::format::lower\npub fn main() -> String = lower("HELLO")\n',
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
    const args = ["--run", root, "--pkg-dir", "../packages"];
    const denied = cli(args, 1);
    expect(denied.stderr).toContain("UnhandledCapabilityError");
    expect(denied.stderr).toContain("--allow-adapter");
    const out = join(root, "bindings");
    cli(["generate", "adapter", pkg, "--out", out]);
    const contract = readFileSync(join(out, "contract.json"), "utf8");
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
    expect(cli([...args, "--allow-adapter", id]).stdout.trim()).toBe("hello");
  });

  it("separates granted line I/O from machine-readable measurement output", () => {
    const file = join(cwd, "lines.voyd");
    writeFileSync(
      file,
      `use std::input
use std::time

pub fn main(): (input::Input, output::Output, time::Time) -> void
  let first = input::read_line() ?? "missing"
  let second = input::read_line() ?? "missing"
  let third = input::read_line() ?? "missing"
  time::sleep(1i64)
  print("lines \${first}:\${second}:\${third}")
`,
    );
    const denied = cli(["--run", file], 1);
    expect(denied.stderr).toContain("Input::read_line()");
    expect(denied.stderr).toContain("--allow-input");
    const measured = cli(
      ["--measure", file, "--allow-output", "--allow-input", "--allow-time"],
      0,
      "reader\r\n\n",
    );
    expect(JSON.parse(measured.stdout).peakLiveFrames).toBeGreaterThan(0);
    expect(measured.stderr).toContain("lines reader::missing\n");
  });

  it("runs a fresh starter with an explicit stdout grant and displays source diagnostics", () => {
    const app = join(cwd, "starter");
    cli(["bootstrap", app, "--template", "console"]);
    expect(cli(["--run", app, "--allow-output"]).stdout).toBe("Hello, Voyd!\n");
    const file = join(app, "src", "main.voyd");
    writeFileSync(
      file,
      "pub fn main() -> i32\n  let count: i32 = false\n  count\n",
    );
    const result = cli(["--check", file], 1);
    expect(result.stderr).toContain(`${file}:2:`);
    expect(result.stderr).toContain("let count: i32 = false");
    expect(result.stderr).toContain("^");
    expect(result.stdout).toBe("");
  });
});
