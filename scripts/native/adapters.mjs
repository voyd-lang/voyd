// Exercise the package-author workflow with one Rust source, one set of
// Voyd tests and two providers. Keep the Wasm Rust target out of npm test.
import { Clock, grant, Sleep } from "@voyd-lang/sdk";
import { fixtureCompiler } from "../selfhost/fixture-compiler.mjs";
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
const generated = join(pkg, "host/generated");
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
const cli = (args, status = 0, input = "") => {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: 300000,
    input,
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
  const generate = ["generate", "adapter", source];
  cli(generate);
  const bindings = join(generated, "voyd_adapter.rs");
  writeFileSync(bindings, "stale");
  assert.match(cli([...generate, "--check"], 1).stderr, /stale generated file/);
  assert.equal(readFileSync(bindings, "utf8"), "stale");
  cli(generate);

  const core = compileProvider(pkg);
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
        join(root, "packages/markdown/host/portable/renderer.wasm"),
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

  await checkSuspension(adapters);

  const args = ["test", source, "--reporter", "json", "--fail-empty-tests"];
  const grants = policy("wire", [
    "adapter:" + interfaces[0],
    {
      kind: "adapter",
      adapter: interfaces[1],
      provider: "wire",
      capabilities: ["voyd.std.time.clock", "voyd.std.time.timer"],
      grants: ["time.monotonic_now", "time.sleep"],
    },
    "adapter:" + interfaces[2],
  ]);
  function check(runtime, flags = []) {
    const result = JSON.parse(
      cli([...args, "--runtime", runtime, ...grants, ...flags]).stdout,
    );
    assert.equal(result.passed, 8);
    return result;
  }
  const node = check("node");
  assert.deepEqual(check("native", ["-o"]), node);
  for (const runtime of ["node", "native"]) {
    checkEffects(runtime, grants);
    const bad = cli(
      ["run", source, "--runtime", runtime, ...grants, "--entry", "bad_id"],
      1,
    );
    assert.match(bad.stderr, /CustomDtoFailure.*\$\[1\]/);
    assert.match(
      cli(
        ["run", source, "--runtime", runtime, ...grants, "--entry", "rejected"],
        1,
      ).stderr,
      /negative difference/,
    );
  }
  const restricted = cli(
    [...args, "--runtime", "native", "--grant", "adapter:" + interfaces[0]],
    1,
  );
  const report = JSON.parse(restricted.stdout);
  assert.equal(report.passed, 5);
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
  function standalone(
    input,
    ids,
    args = ids.flatMap((id) => ["--grant", "adapter:" + id]),
  ) {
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
    return execFileSync(image, args, {
      encoding: "utf8",
      env: { ...process.env, PATH: dir },
    }).trim();
  }
  assert.equal(standalone(source, interfaces.slice(0, 2)), "42");
  assert.equal(standalone(markdown, ["voyd:markdown/renderer@2"]), "2");
  assert.equal(standalone(source, interfaces.slice(0, 2)), "42");
  assert.equal(
    execFileSync(
      image,
      [
        "--entry",
        "after_delay",
        ...policy("standalone", [
          {
            kind: "external",
            external: interfaces[1] + "::delayed",
            grants: ["time.monotonic_now", "time.sleep"],
          },
        ]),
      ],
      { encoding: "utf8", env: { ...process.env, PATH: dir } },
    ).trim(),
    "42",
  );
  // The ordinary wire image needs no auth library, even in a build
  // directory previously used for a feature-enabled runner.
  const unlinked = spawnSync(image, ["--grant", "auth.random"], {
    encoding: "utf8",
  });
  assert.notEqual(unlinked.status, 0);
  assert.match(unlinked.stderr, /auth-adapters feature/);
  const glue = portable + ".mjs";
  const run = ["run", source, ...grants];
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
  // The reply variant is part of the ABI even when the lowered core
  // uses the same register width for both types.
  for (const witSource of [
    wit.replace("active: bool", "active: s32"),
    wit.replace("op0(s64)", "op0(u64)"),
  ]) {
    assert.notEqual(witSource, wit);
    const wrong = await componentEmbed({
      binary,
      witSource,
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
  }
  // A valid unrelated module must not be accepted based on its manifest.
  // Linking a native implementation must then take priority over this file.
  cpSync(join(root, "packages/markdown/host/portable/renderer.wasm"), portable);
  assert.match(
    cli(["run", source, "--runtime", "native", ...grants], 1).stderr,
    /Missing provider interface/,
  );
  manifest({ native: "./host/native/Cargo.toml" });
  assert.deepEqual(check("native"), node);
  checkDelegatedAuth(scope, standalone);
  console.log(
    "Passed the same Voyd tests with portable Node, portable Wasmtime and linked Rust providers.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function compileProvider(folder) {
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
    { cwd: join(folder, "host/native"), stdio: "inherit" },
  );
  return join(dir, "target", target, "release", "voyd_test_wire.wasm");
}

// The program contains no direct auth call. Only the portable component
// invokes the random operation. The executable must still link its adapter.
function checkDelegatedAuth(scope, standalone) {
  const folder = join(dir, "node_modules", "delegate");
  const src = join(folder, "src");
  const rust = join(folder, "host/native");
  const id = "tests:wire/delegate@1";
  symlinkSync(join(root, "packages/auth"), join(scope, "auth"), "junction");
  mkdirSync(src, { recursive: true });
  mkdirSync(join(rust, "src"), { recursive: true });
  for (const name of ["Cargo.toml", "Cargo.lock"])
    cpSync(join(pkg, "host/native", name), join(rust, name));
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({
      name: "delegate",
      voyd: {
        adapter: { abi: 1, interfaces: [id], portable: "./provider.wasm" },
      },
    }),
  );
  writeFileSync(
    join(src, "pkg.voyd"),
    `use pkg::auth::platform::Random
@external(id: "tests:wire/delegate@1")
pub fn sample(): Random -> i32
pub fn main(): Random -> i32
  sample()
`,
  );
  writeFileSync(
    join(rust, "src/lib.rs"),
    `#[path = "../../generated/voyd_adapter.rs"]
mod bindings;
struct Delegate;
impl bindings::Adapter for Delegate {
    async fn sample(&self) -> anyhow::Result<i32> {
        use bindings::{host, VoydAuthRandomGenerateResult as Random};
        match host::voyd_auth_random_generate().await? {
            Random::Ok { value } => Ok(value.len() as i32),
            Random::Err { .. } => anyhow::bail!("Random generation failed"),
        }
    }
}
pub fn adapter() -> bindings::Bindings { bindings::bind(Delegate) }
`,
  );
  cli(["generate", "adapter", src]);
  cli([
    "build",
    "adapter",
    compileProvider(folder),
    "--out",
    join(folder, "provider.wasm"),
  ]);
  const access = policy("delegate", [
    {
      kind: "external",
      external: id + "::sample",
      grants: ["auth.random"],
    },
  ]);
  assert.equal(standalone(src, [id], access), "43");
}

async function checkSuspension(adapters) {
  // Same prebuilt registry, overlapping calls with different clocks. A
  // cancelled call must release its provider even if the handler resolves late.
  const sdk = await fixtureCompiler();
  const app = await sdk.compile({
    entryPath: join(source, "pkg.voyd"),
    optimize: true,
  });
  assert(app.success, JSON.stringify(app.diagnostics));
  const options = (...grants) => ({
    entryName: "after_delay",
    grants: [grant.external("delayed", adapters[0], { grants })],
  });
  const pending = Promise.withResolvers();
  const began = Promise.withResolvers();
  const abort = new AbortController();
  let reads = 0;
  const first = app.run({
    signal: abort.signal,
    ...options(
      ...grant.time({
        monotonicNowMillis: () => BigInt(++reads),
        sleepMillis: (ms, signal) => {
          assert.equal(ms, 1);
          began.resolve(signal);
          return pending.promise;
        },
      }),
    ),
  });
  const signal = await began.promise;
  const other = (isolation) =>
    app.run({
      ...options(
        ...grant.time({
          monotonicNowMillis: () => 100n,
          sleepMillis: async () => {},
        }),
      ),
      isolation,
    });
  assert.equal(await other(), 42);
  abort.abort();
  await assert.rejects(first, /cancel/i);
  assert(signal.aborted);
  pending.resolve();
  assert.equal(await other(), 42);
  assert.equal(await other("worker"), 42);
  assert.equal(reads, 1);
  await assert.rejects(
    app.run(
      options(
        Sleep.sleep(async () => {}),
        grant.handler(Clock.monotonicNow, (control) => control.tail("invalid")),
      ),
    ),
    /i64/,
  );

  if (process.env.VOYD_BROWSER_TEST === "1") await checkBrowser(app.wasm);
}

function policy(name, grants) {
  const path = join(dir, name + ".json");
  writeFileSync(path, JSON.stringify({ grants }));
  return ["--grants", path];
}

function checkEffects(runtime, grants) {
  assert.equal(
    cli([
      "run",
      source,
      "--runtime",
      runtime,
      "--entry",
      "interrupt",
      ...grants,
    ]).stdout.trim(),
    "true",
  );
  const delayed = [
    "run",
    source,
    "--runtime",
    runtime,
    "--entry",
    "after_delay",
  ];
  const external = interfaces[1] + "::delayed";
  assert.match(
    cli([...delayed, "--grant", "external:" + external, "--grant", "time"], 1)
      .stderr,
    /Missing capability/,
  );
  // Direct time authority never becomes the portable method's authority.
  for (const delegated of [[], ["time.monotonic_now"]]) {
    const flags = policy("partial", [
      "time",
      {
        kind: "external",
        external,
        capabilities: ["voyd.std.time.clock", "voyd.std.time.timer"],
        grants: delegated,
      },
    ]);
    assert.match(cli([...delayed, ...flags], 1).stderr, /No handler granted/);
  }
  const relay = [
    "run",
    source,
    "--runtime",
    runtime,
    "--entry",
    "relay",
    ...policy("relay", [
      {
        kind: "external",
        external: interfaces[1] + "::copy_line",
        grants: ["input", "output"],
      },
    ]),
    "-o",
  ];
  assert.equal(cli(relay, 0, "hello 🐇\n").stdout.trim(), "hello 🐇\n42");
  assert.match(cli(relay, 1).stderr, /End of input/);
}

// Bundle the actual static registry into a clean browser realm. No Node
// hooks, host imports or JSPI helpers are available to the component.
async function checkBrowser(wasm) {
  const { build } = await import("esbuild");
  const { launchChromium } = await import("../testing/headless-chromium.mjs");
  const { outputFiles } = await build({
    stdin: {
      contents: `import {grant,runWasm,systemClock} from "@voyd-lang/js-host";
        import {adapters} from ${JSON.stringify(join(dir, "registry.ts"))};
        const grants = [grant.external("delayed", adapters[0], { grants: grant.time(systemClock) })];
        globalThis.run = wasm => runWasm({wasm,grants,entryName:"after_delay"});`,
      resolveDir: root,
    },
    format: "iife",
    bundle: true,
    write: false,
    conditions: ["voyd-source"],
  });
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.evaluate(() => {
      for (const name of ["Suspending", "promising"])
        Object.defineProperty(WebAssembly, name, { value: undefined });
    });
    await page.addScriptTag({ content: outputFiles[0].text });
    assert.equal(
      await page.evaluate(
        (bytes) =>
          globalThis.run(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))),
        Buffer.from(wasm).toString("base64"),
      ),
      42,
    );
    console.log("Verified typed suspension in Chromium without JSPI.");
  } finally {
    await browser.close();
  }
}
