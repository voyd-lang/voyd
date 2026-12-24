// Exercise the package-author workflow with one Rust source, one set of
// Voyd tests and two providers. Keep the Wasm Rust target out of npm test.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { componentParts } from "@voyd-lang/package-adapter";
import {
  componentEmbed,
  componentNew,
} from "@bytecodealliance/jco-transpile/wasm-tools";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "apps/cli/bin/vt.js");
const dir = mkdtempSync(join(tmpdir(), "voyd-adapter-"));
const pkg = join(dir, "node_modules", "wire");
const source = join(pkg, "src");
const generated = join(pkg, "generated");
const portable = join(pkg, "provider.wasm");
const interfaces = [
  "tests:wire/packet@1",
  "tests:wire/calc@1",
  "tests:wire/packet@2",
];
const manifest = (extra = {}) =>
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "wire",
      voyd: {
        adapter: { abi: 1, interfaces, portable: "./provider.wasm", ...extra },
      },
    }),
  );
const cli = (args, status = 0) => {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: 300000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
};

try {
  cpSync(join(root, "tests/integration/fixtures/adapters"), pkg, {
    recursive: true,
  });
  manifest();
  const generate = ["generate", "adapter", source, "--out", generated];
  cli(generate);
  const bindings = join(generated, "voyd_adapter.rs");
  writeFileSync(bindings, "stale");
  assert.match(cli([...generate, "--check"], 1).stderr, /stale generated file/);
  assert.equal(readFileSync(bindings, "utf8"), "stale");
  cli(generate);

  const target = "wasm32-unknown-unknown";
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--target",
      target,
      "--target-dir",
      join(dir, "target"),
    ],
    { cwd: pkg, stdio: "inherit" },
  );
  const core = join(dir, "target", target, "release", "voyd_test_wire.wasm");
  const build = ["build", "adapter", core, "--out", portable];
  cli(build);
  cli([...build, "--check"]);
  assert.doesNotMatch(
    readFileSync(portable + ".mjs", "utf8"),
    /WebAssembly\.(Suspending|promising)/,
  );
  cli([...generate, "--check", "--portable", portable]);
  assert.match(
    cli(
      [
        ...generate,
        "--check",
        "--portable",
        join(root, "packages/markdown/renderer/renderer.wasm"),
      ],
      1,
    ).stderr,
    /Stale contract/,
  );

  // A package with no JS entry also works in a static browser registry.
  const scope = join(dir, "node_modules", "@voyd-lang");
  mkdirSync(scope);
  symlinkSync(
    join(root, "packages/package-adapter"),
    join(scope, "package-adapter"),
    "junction",
  );
  const registry = join(dir, "registry.ts");
  const command = ["generate", "registry", source, "--out", registry];
  cli(command);
  cli([...command, "--check"]);
  const { adapters } = await import(pathToFileURL(registry).href);
  assert.equal(adapters.length, 1);
  assert.throws(
    () => adapters[0].implementation[interfaces[1]].difference(0, 1),
    /negative difference/,
  );
  assert.equal(adapters[0].implementation[interfaces[1]].difference(45, 3), 42);

  const args = ["test", source, "--reporter", "json", "--fail-empty-tests"];
  const grants = interfaces.flatMap((id) => ["--allow-adapter", id]);
  function check(runtime, flags = []) {
    const result = JSON.parse(
      cli([...args, "--runtime", runtime, ...grants, ...flags]).stdout,
    );
    assert.equal(result.passed, 6);
    return result;
  }
  const node = check("node");
  assert.deepEqual(check("native", ["-o"]), node);
  for (const runtime of ["node", "native"]) {
    const bad = cli(
      ["--run", source, "--runtime", runtime, ...grants, "--entry", "bad_id"],
      1,
    );
    assert.match(bad.stderr, /CustomDtoFailure.*\$\[1\]/);
    assert.match(
      cli(
        [
          "--run",
          source,
          "--runtime",
          runtime,
          ...grants,
          "--entry",
          "rejected",
        ],
        1,
      ).stderr,
      /negative difference/,
    );
  }
  const restricted = cli(
    [...args, "--runtime", "native", "--allow-adapter", interfaces[0]],
    1,
  );
  const report = JSON.parse(restricted.stdout);
  assert.equal(report.passed, 4);
  const failure = report.results.find(
    (test) => test.status === "failed" && test.error.includes(interfaces[1]),
  );
  assert.doesNotMatch(failure.error, /^Error: Error:/);
  assert.match(failure.error, /Missing native package adapter/);
  assert.ok(failure.error.includes(interfaces[1]));
  assert.ok(failure.location.line > 0);
  // Alternate two AOT registries in the shared Cargo build directory.
  // Both precompile provider slot zero. A repeat must keep its own module.
  symlinkSync(
    join(root, "packages/markdown"),
    join(scope, "markdown"),
    "junction",
  );
  const markdown = join(dir, "render.voyd");
  writeFileSync(
    markdown,
    'use pkg::markdown::to_static\npub fn main() -> i32\n  to_static("# Hello").len()\n',
  );
  const image = join(dir, process.platform === "win32" ? "app.exe" : "app");
  function standalone(input, ids) {
    const include = ids.flatMap((id) => ["--include-adapter", id]);
    cli([
      "build",
      input,
      "--target",
      "native",
      "--aot",
      "-o",
      "--out",
      image,
      ...include,
    ]);
    return execFileSync(
      image,
      ids.flatMap((id) => ["--allow-adapter", id]),
      {
        encoding: "utf8",
        env: { ...process.env, PATH: dir },
      },
    ).trim();
  }
  assert.equal(standalone(source, interfaces.slice(0, 2)), "42");
  assert.equal(standalone(markdown, ["voyd:markdown/renderer@2"]), "2");
  assert.equal(standalone(source, interfaces.slice(0, 2)), "42");
  const glue = portable + ".mjs";
  const run = ["--run", source, ...grants];
  const original = readFileSync(glue, "utf8");
  // A package may ship its prebuilt glue under a different filename.
  // Check its declared path rather than a good neighboring file.
  manifest({ bindings: "./published.mjs" });
  const verify = [...generate, "--check", "--portable", portable];
  assert.match(cli(verify, 1).stderr, /published\.mjs/);
  const published = join(pkg, "published.mjs");
  writeFileSync(published, original);
  cli(verify);
  cli([...command, "--check"]);
  assert.equal(cli(run).stdout.trim(), "42");
  writeFileSync(published, original + "\n");
  assert.match(cli(verify, 1).stderr, /Stale component bindings/);
  manifest({ bindings: "./provider.wasm.mjs" });
  writeFileSync(
    glue,
    original.replace(/componentHash = ".*"/, 'componentHash = "stale"'),
  );
  assert.match(cli(run, 1).stderr, /Stale component bindings/);
  assert.match(
    cli([...command, "--check"], 1).stderr,
    /Stale component bindings/,
  );
  assert.match(cli([...build, "--check"], 1).stderr, /stale adapter output/);
  writeFileSync(glue, original);

  // A valid component with all expected names and the right Voyd contract,
  // but a different nested field type. Reject it before invoking the guest.
  manifest();
  const wit = readFileSync(join(generated, "interface.wit"), "utf8");
  const binary = componentParts(readFileSync(portable)).core;
  const wrong = await componentEmbed({
    binary,
    witSource: wit.replace("active: bool", "active: s32"),
    world: "voyd-provider",
  });
  writeFileSync(portable, await componentNew(wrong));
  for (const runtime of ["node", "native"])
    assert.match(
      cli([...run, "--runtime", runtime], 1).stderr,
      /Component signature/,
    );
  assert.match(
    cli([...generate, "--check", "--portable", portable], 1).stderr,
    /Component signature/,
  );
  // A valid unrelated module must not be accepted based on its manifest.
  // Linking a native implementation must then take priority over this file.
  cpSync(join(root, "packages/markdown/renderer/renderer.wasm"), portable);
  assert.match(
    cli(["--run", source, "--runtime", "native", ...grants], 1).stderr,
    /Missing provider interface/,
  );
  manifest({ native: "./Cargo.toml" });
  assert.deepEqual(check("native"), node);
  console.log(
    "Passed the same Voyd tests with portable Node, portable Wasmtime and linked Rust providers.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
