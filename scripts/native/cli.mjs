import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.argv[2];
const bin = resolve("apps/cli/bin/vt.js");
const cli = (...args) =>
  execFileSync(process.execPath, [bin, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: 300000,
  });
const demo = join(dir, "program.voyd");
const site = resolve("tests/integration/fixtures/web/routes.voyd");
const env = { ...process.env, PATH: dir };
const exe = process.platform === "win32" ? ".exe" : "";
writeFileSync(
  demo,
  `use pkg::web::all
use std::input
use std::log
use std::output
use std::time
use std::task
use std::vx::all
pub fn static_page(): VxRenderer -> String
  let tree: Html<i32> = <article><p>{"<post>"}</p></article>
  match render_static(tree)
    Ok { value }: value
    Err { error }: panic(error)
pub fn main() -> i32 = 21 * 2
pub fn plus(n: i32) -> i32 = n + 1
pub fn high(n: u32) -> u32 = n
pub fn full(n: u64) -> u64 = n
pub obj Packet { tag: u32, items: Array<u64> }
pub fn packet(p: Packet) -> Packet = p
pub fn negative(n: f64) -> bool = 1.0 / n < 0.0
pub fn ratio(n: f64) -> { amount: f64 } = { amount: n }
pub fn spin() -> void
  while true:
    void
pub fn terminate(code: i32): (output::Output, output::Stderr, log::Log, process::Exit) -> never
  try
    print("out")
    log::info("hidden")
    log::warn("warning")
    exit(code)
  finally:
    print("done", to: stderr)
test "early exit"
  exit(0)
pub fn emit(): output::Output -> void
  output::Output::write("é")
pub fn child(): task::TaskRuntime -> i32
  let work = task::spawn(() => 1)
  work.await()
  1
pub fn server(): (HttpServer, output::Output) -> void
  serve(port: 3000) do:
    get("/health") do:
      "alive"
    get("/small") do:
      output::print("é")
      "small"
    get("/large") do:
      output::print("éé")
      "large"
    get("/task") do:
      json({ value: child() })
    get("/delay") do:
      time::sleep(1i64)
      "done"
    get("/clock") do:
      assert(time::SystemTime::now().unix_millis() > 0i64)
      "clock"
  output::print("stopped")
pub fn console(): (input::Input, output::Output, time::Time) -> void
  let start = time::Instant::now()
  time::sleep(1i64)
  assert(start.elapsed().as_millis() >= 0i64)
  assert(time::SystemTime::now().unix_millis() > 0i64)
  output::print(input::read_line() ?? "no value")
  output::print(input::read_line() ?? "no value")
  output::print(input::read_line() ?? "eof")
`,
);
assert.equal(cli("run", demo, "--runtime", "native").trim(), "42");
const measured = JSON.parse(
  cli("run", demo, "--runtime", "native", "--measure"),
);
assert.equal(measured.value, 42);
assert(measured.peakLiveFrames > 0);

const emitted = cli("build", demo, "--target", "wasm", "-o").trim();
assert(WebAssembly.validate(readFileSync(emitted)));
assert.equal(
  cli(
    "run",
    emitted,
    "--runtime",
    "native",
    "--entry",
    "plus",
    "--args",
    "[8]",
  ).trim(),
  "9",
);

function checkExit(bin, args, code) {
  const result = spawnSync(
    bin,
    [
      ...args,
      "--entry",
      "terminate",
      "--args",
      JSON.stringify([code]),
      "--grant",
      "output",
      "--grant",
      "stderr",
      "--grant",
      "log",
      "--grant",
      "exit",
      "--log-level",
      "warn",
    ],
    { cwd: dir, encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, code, result.stderr);
  assert.equal(result.stdout, "out\n");
  assert.equal(result.stderr, "[warn] warning\ndone\n");
}

// Compare JSON numbers, decimal strings and nested boxes on the same binary.
for (const runtime of ["native", "node"]) {
  checkExit(process.execPath, [bin, "run", emitted, "--runtime", runtime], 17);
  const early = spawnSync(
    process.execPath,
    [bin, "test", demo, "--runtime", runtime, "--grant", "exit"],
    { cwd: dir, encoding: "utf8", timeout: 30000 },
  );
  assert.equal(early.status, 1);
  assert.match(early.stderr, /Voyd exited with status 0/);
  assert.equal(
    cli(
      "run",
      emitted,
      "--runtime",
      runtime,
      "--entry",
      "static_page",
      "--grant",
      "vx",
    ).trim(),
    "<article><p>&lt;post&gt;</p></article>",
  );
  const invoke = (entry, value) =>
    cli(
      "run",
      emitted,
      "--runtime",
      runtime,
      "--entry",
      entry,
      "--args",
      JSON.stringify([value]),
    ).trim();
  const packet = { tag: 4294967295, items: ["0", "18446744073709551615"] };
  assert.equal(JSON.parse(invoke("high", packet.tag)), packet.tag);
  assert.equal(invoke("full", packet.items[1]), packet.items[1]);
  assert.deepEqual(JSON.parse(invoke("packet", packet)), packet);
  assert.throws(() => invoke("high", -1), /TypeMismatch|u32/);
  assert.throws(
    () => invoke("full", "18446744073709551616"),
    /TypeMismatch|u64/,
  );
}

// Run the teaching example and path probes against the same Wasm on both hosts.
const files = join(dir, "files.voyd");
writeFileSync(
  files,
  readFileSync("examples/static-files/main.voyd", "utf8") +
    `
pub fn list(path: String): fs::Directories -> Result<Array<fs::DirEntry>, fs::IoError>
  fs::read_dir(path)
pub fn read(path: String): fs::Fs -> Result<String, fs::IoError>
  fs::read_string(path)
pub fn write(path: String): fs::Fs -> Result<Unit, fs::IoError>
  fs::write(path, "changed")
`,
);
const fileWasm = cli("build", files, "--out", join(dir, "files.wasm")).trim();
const content = join(dir, "content");
mkdirSync(join(content, "folder"), { recursive: true });
writeFileSync(join(content, "z.md"), "é");
writeFileSync(join(content, "bad.txt"), Buffer.from([0xff]));
writeFileSync(join(dir, "outside.txt"), "private");
writeFileSync(join(content, "A.md"), "home");
symlinkSync("A.md", join(content, "link.md"));
symlinkSync("content", join(dir, "alias"));
const policy = join(dir, "files.json");
writeFileSync(
  policy,
  JSON.stringify({
    grants: [
      "fs.read_dir:content",
      "fs.read:content",
      "fs.create_dir:dist",
      "fs.write:dist",
    ],
  }),
);
for (const runtime of ["native", "node"]) {
  const invoke = (entry, ...args) =>
    JSON.parse(
      cli(
        "run",
        fileWasm,
        "--runtime",
        runtime,
        "--entry",
        entry,
        "--args",
        JSON.stringify(args),
        "--grants",
        policy,
      ),
    );
  assert.deepEqual(invoke("list", "content/"), {
    $variant: "Ok",
    value: [
      { name: "A.md", is_file: true, is_dir: false },
      { name: "bad.txt", is_file: true, is_dir: false },
      { name: "folder", is_file: false, is_dir: true },
      { name: "link.md", is_file: false, is_dir: false },
      { name: "z.md", is_file: true, is_dir: false },
    ],
  });
  assert.deepEqual(invoke("main"), { $variant: "Ok", value: 2 });
  const page = join(dir, "dist/z.html");
  assert.match(readFileSync(page, "utf8"), /Read 2 bytes[^<]*<\/p>\n$/);
  writeFileSync(page, "stale".repeat(100));
  const hardLink = "dist/" + runtime + ".txt";
  linkSync(join(dir, "outside.txt"), join(dir, hardLink));
  assert.equal(invoke("write", hardLink).error.code, "EACCES");
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "private");
  assert.equal(invoke("read", "content/bad.txt").error.code, "UTF8");
  assert.equal(invoke("read", "content/folder").error.code, "EISDIR");
  assert.equal(invoke("read", "content/missing.md").error.code, "ENOENT");
  for (const path of [
    "content/../demo",
    "content/link.md",
    "content/folder/nested",
    "/content/A.md",
    "dist/z.html",
  ])
    assert.equal(invoke("read", path).error.code, "EACCES");
  assert.equal(invoke("list", "content/folder").error.code, "EACCES");
  assert.equal(invoke("write", "dist/../content/A.md").error.code, "EACCES");
  assert.equal(readFileSync(join(content, "A.md"), "utf8"), "home");
  const linked = cli(
    "run",
    fileWasm,
    "--runtime",
    runtime,
    "--entry",
    "list",
    "--args",
    '["alias"]',
    "--grant",
    "fs.read_dir:alias",
  );
  assert.equal(JSON.parse(linked).error.code, "EACCES");
}

// Simulate a stale ABI declaration while retaining the standard operation ID.
const stale = join(dir, "stale.wasm");
const mismatch = readFileSync(emitted);
const original = '"effect":"voyd.std.output"';
let effect = mismatch.indexOf(original);
assert(effect >= 0);
while (effect >= 0) {
  mismatch.write('"effect":"voyd.old.output"', effect);
  effect = mismatch.indexOf(original, effect + original.length);
}
writeFileSync(stale, mismatch);
for (const runtime of ["native", "node"]) {
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          bin,
          "run",
          stale,
          "--runtime",
          runtime,
          "--entry",
          "emit",
          "--grant",
          "output",
        ],
        { cwd: dir, stdio: "pipe", timeout: 30000 },
      ),
    (error) =>
      error.stdout.length === 0 && /contract mismatch/i.test(error.stderr),
  );
  const inspected = JSON.parse(
    cli(
      "inspect",
      emitted,
      "--entry",
      "server",
      "--json",
      "--runtime",
      runtime,
      "--grant",
      "time",
      "--grant",
      "output",
      "--request-grant",
      "time.sleep",
    ),
  );
  assert.deepEqual(inspected.request.missing.map((item) => item.id).sort(), [
    "voyd.std.output.write",
    "voyd.std.time.system_now",
  ]);
  await check(
    process.execPath,
    [
      bin,
      "serve",
      emitted,
      "--runtime",
      runtime,
      "--entry",
      "server",
      "--grant",
      "output",
      "--grant",
      "time",
      "--request-grant",
      "output",
      "--request-grant",
      "time.sleep",
      "--request-max-output-bytes",
      "3",
      "--request-max-tasks",
      "0",
      "--openapi",
    ],
    process.env,
    undefined,
    async (get) => {
      assert.equal((await get("/delay")).status, 200);
      assert.equal((await get("/clock")).status, 500);
      assert.equal((await get("/small")).status, 200);
      assert.equal((await get("/large")).status, 500);
      assert.equal((await get("/task")).status, 500);
      assert.equal((await get("/small")).status, 200);
    },
  );
  // Exercise the same instrument-free bytes on both engines. Put a hard
  // bound on the test as well as the guest, including synchronous loops.
  for (const [entry, flags, denied] of [
    ["spin", ["--timeout-ms", "150"], /timeoutMs/],
    ["child", ["--max-tasks", "0"], /maxTasks/],
    [
      "emit",
      ["--grant", "output", "--max-output-bytes", "1"],
      /maxOutputBytes/,
    ],
    ["console", ["--grant", "time.sleep"], /monotonic_now/],
    ["server", [], /serve/],
  ]) {
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            bin,
            "run",
            emitted,
            "--runtime",
            runtime,
            "--entry",
            entry,
            ...flags,
          ],
          { cwd: dir, stdio: "pipe", timeout: 30000 },
        ),
      (error) =>
        error.stdout.length === 0 && denied.test(error.stderr.toString()),
    );
  }
  assert.equal(
    cli(
      "run",
      emitted,
      "--runtime",
      runtime,
      "--entry",
      "negative",
      "--args",
      "[-0]",
    ).trim(),
    "true",
  );
}

const standalone = join(dir, "demo" + exe);
cli("build", demo, "--target", "native", "--out", standalone);
checkExit(standalone, [], 0);
assert.equal(
  execFileSync(standalone, [], { env, encoding: "utf8" }).trim(),
  "42",
);

for (const n of ["-0", "2e-9", "1e+19", "1e+24"]) {
  const result = execFileSync(
    standalone,
    ["--entry", "ratio", "--args", "[" + n + "]"],
    { env, encoding: "utf8" },
  );
  assert.equal(result.trim(), JSON.stringify({ amount: Number(n) }));
}

assert.throws(
  () =>
    execFileSync(standalone, ["--entry", "console"], { env, stdio: "pipe" }),
  /No handler granted/,
);
assert.equal(
  execFileSync(
    standalone,
    [
      "--entry",
      "console",
      "--grant",
      "input",
      "--grant",
      "output",
      "--grant",
      "time",
    ],
    { env, input: "café\r\n\n", encoding: "utf8" },
  ),
  "café\n\neof\n",
);

await check(
  standalone,
  ["--serve", "--entry", "server", "--grant", "output"],
  env,
  "stopped",
);
const http = join(dir, "http" + exe);
cli("build", site, "--target", "native", "--aot", "-o", "--out", http);
assert.throws(
  () => execFileSync(http, [], { env, stdio: "pipe", timeout: 5000 }),
  /serve/,
);
await check(http, ["--serve"], env);
for (const runtime of ["native", "node"]) {
  await check(
    process.execPath,
    [bin, "serve", join(dir, "routes.optimized.wasm"), "--runtime", runtime],
    process.env,
  );
}
await adapters();
console.log(
  "Native CLI, linked adapters, portable artifact and standalone images passed",
);

async function adapters() {
  const id = "tests:runtime/math@1";
  const capability = "voyd.tests.database";
  const renderer = "voyd:markdown/renderer@2";
  const scope = join(dir, "node_modules", "@voyd-lang");
  mkdirSync(scope, { recursive: true });
  symlinkSync(
    resolve("packages/markdown"),
    join(scope, "markdown"),
    "junction",
  );
  const pkg = join(dir, "node_modules", "test-adapter");
  mkdirSync(join(pkg, "host/native/src"), { recursive: true });
  cpSync(join(dir, "generated"), join(pkg, "host/generated"), {
    recursive: true,
  });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "test-adapter",
      voyd: {
        adapter: {
          abi: 1,
          interfaces: [id],
          native: "./host/native/Cargo.toml",
        },
      },
    }),
  );
  writeFileSync(
    join(pkg, "host/native/Cargo.toml"),
    `[package]
name = "test-math"
version = "0.1.0"
edition = "2024"
[dependencies]
anyhow = "1"
serde_json = "1"
tokio = { version = "1", features = ["time"] }
`,
  );
  writeFileSync(
    join(pkg, "host/native/src/lib.rs"),
    `#[path="../../generated/voyd_adapter.rs"]
mod math;
struct Provider;
impl math::Adapter for Provider {
    fn triple(&self, n: i32) -> anyhow::Result<i32> { Ok(n*3) }
    async fn remote(&self, n: i32) -> anyhow::Result<i32> {
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        Ok(n*2)
    }
}
pub fn adapter() -> math::Bindings {
    assert!(std::env::var_os("VOYD_TEST_UNUSED_ADAPTER").is_none(), "unused provider initialized");
    math::bind(Provider)
}
`,
  );
  const policy = (name, settings) => {
    const path = join(dir, name + ".json");
    writeFileSync(path, JSON.stringify(settings));
    return ["--grants", path];
  };
  const adapter = {
    kind: "adapter",
    adapter: id,
    provider: "test-adapter",
    capabilities: [capability],
  };
  const permission = policy("math", { grants: [adapter] });
  assert.equal(
    cli(
      "run",
      join(dir, "adapter.optimized.wasm"),
      "--entry",
      "via_adapter",
      "--runtime",
      "native",
      ...permission,
    ).trim(),
    "42",
  );

  const source = join(dir, "adapter-server.voyd");
  writeFileSync(
    source,
    `use pkg::web::all
use pkg::markdown::{ StaticHtml, to_static }

@capability(id: "voyd.tests.database")
trait Database
  @operation(id: "database.lookup")
  fn lookup(self, id: i32) -> i32

@external(id: "tests:runtime/math@1")
fn triple(value: i32) -> i32

@external(id: "tests:runtime/math@1")
fn remote(value: i32): Database -> i32

pub fn main(): Database -> i32
  triple(remote(7))

pub fn render(text: String) -> StaticHtml
  to_static(text)

pub fn combined(): Database -> i32
  let amount = remote(7)
  amount * to_static("**one**").len()

pub fn server(): HttpServer -> void
  serve(port: 0) do:
    get("/health") do:
      "alive"
    get("/price/:n") do(req: { params: { n: i32 } }):
      json({ price: triple(remote(req.params.n)) })
`,
  );
  const render = [
    "--entry",
    "render",
    "--grant",
    "adapter:" + renderer,
    "--args",
    JSON.stringify([
      "# Hello 🐇\n\n[bad](javascript:alert(1)) **ok**\n\n3. [x] done",
    ]),
  ];
  const expected = JSON.parse(cli("run", source, ...render));
  assert.deepEqual(
    JSON.parse(cli("run", source, "--runtime", "native", ...render)),
    expected,
  );
  const image = join(dir, "linked" + exe);
  cli(
    "build",
    source,
    "--target",
    "native",
    "--include-adapter",
    id,
    "--include-adapter",
    renderer,
    "--out",
    image,
    "-o",
    "--aot",
  );
  const run = (...args) =>
    execFileSync(image, args, { env, stdio: "pipe", encoding: "utf8" }).trim();
  const withoutMath = (...args) =>
    execFileSync(image, args, {
      env: { ...env, VOYD_TEST_UNUSED_ADAPTER: "1" },
      stdio: "pipe",
      encoding: "utf8",
    }).trim();
  assert.throws(() => withoutMath(), /Missing native package adapter/);
  assert.throws(
    () => run("--grant", "adapter:" + id),
    /External function denied/,
  );
  assert.throws(
    () => run("--grant", "external:" + id + "::remote"),
    /Missing capability voyd.tests.database/,
  );
  assert.throws(
    () =>
      withoutMath(
        ...policy("wrong", {
          grants: [{ ...adapter, provider: "wrong-package" }],
        }),
      ),
    /Expected provider/,
  );
  assert.throws(
    () =>
      run(
        ...policy("one", { grants: [{ ...adapter, functions: ["remote"] }] }),
      ),
    /denied.*triple/,
  );
  assert.equal(run(...permission), "42");
  assert.deepEqual(JSON.parse(withoutMath(...render)), expected);
  // Keep one process-level check. Both parsers exercise the full shared corpus.
  assert.throws(
    () =>
      withoutMath(
        ...policy("invalid", { grants: [{ ...adapter, functions: null }] }),
      ),
    /Invalid grants file/,
  );
  assert.throws(
    () => run("--entry", "combined", ...permission),
    /Missing native package adapter/,
  );
  assert.equal(
    run(
      "--entry",
      "combined",
      ...policy("combined", { grants: [adapter, "adapter:" + renderer] }),
    ),
    "42",
  );

  // A startup grant cannot be borrowed by a request. The successful
  // request calls the sync provider again after a real asynchronous wait.
  const entry = ["--serve", "--entry", "server"];
  await check(image, [...entry, ...permission], env, undefined, async (get) => {
    assert.equal((await get("/price/7")).status, 500);
  });
  await check(
    image,
    [...entry, ...policy("request", { request: { grants: [adapter] } })],
    env,
    undefined,
    async (get) => {
      await Promise.all(
        Array.from({ length: 16 }, async (_, n) => {
          assert.deepEqual(await (await get("/price/" + n)).json(), {
            price: n * 6,
          });
        }),
      );
    },
  );
}

async function check(cmd, args, environment, cleanup, verify) {
  const proc = spawn(cmd, [...args, "--port", "0"], {
    env: environment,
    cwd: dir,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(proc, "exit");
  const drained = once(proc, "close");
  const reader = createInterface({ input: proc.stdout });
  const timeout = setTimeout(() => proc.kill("SIGTERM"), 30000);
  try {
    const [line] = await Promise.race([once(reader, "line"), ended]);
    assert.match(line, /^Listening on http:\/\/127\.0\.0\.1:\d+$/);
    const url = line.slice("Listening on ".length);
    const get = (path) =>
      fetch(url + path, { signal: AbortSignal.timeout(5000) });
    assert.equal(await (await get("/health")).text(), "alive");
    assert.equal(
      (await get("/openapi.json")).status,
      args.includes("--openapi") ? 200 : 404,
    );
    if (cleanup) return;
    if (verify) {
      await verify(get);
      return;
    }
    const counts = await Promise.all(
      Array.from(
        { length: 32 },
        async () => (await (await get("/visits")).json()).count,
      ),
    );
    assert.deepEqual(
      counts.toSorted((a, b) => a - b),
      Array.from({ length: 32 }, (_, i) => i + 1),
    );
  } finally {
    const tail = [];
    reader.on("line", (line) => tail.push(line));
    proc.kill("SIGINT");
    const close = await ended;
    clearTimeout(timeout);
    await drained;
    if (process.platform !== "win32") {
      assert.deepEqual(close, [0, null]);
      if (cleanup) assert.deepEqual(tail, [cleanup]);
    }
  }
}
