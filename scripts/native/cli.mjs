import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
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
use std::output
use std::time
pub fn main() -> i32 = 21 * 2
pub fn plus(n: i32) -> i32 = n + 1
pub fn negative(n: f64) -> bool = 1.0 / n < 0.0
pub fn ratio(n: f64) -> { amount: f64 } = { amount: n }
pub fn server(): (HttpServer, output::Output) -> void
  serve(port: 3000) do:
    get("/health") do:
      "alive"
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
assert.equal(cli("--runtime", "native", "--run", demo).trim(), "42");
const measured = JSON.parse(cli("--runtime", "native", "--measure", demo));
assert.equal(measured.value, 42);
assert(measured.peakLiveFrames > 0);

const emitted = cli("build", demo, "--target", "wasm", "-o").trim();
assert(WebAssembly.validate(readFileSync(emitted)));
assert.equal(
  cli(
    "--run-wasm",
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

for (const runtime of ["native", "node"]) {
  assert.equal(
    cli(
      "--run-wasm",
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
    ["--entry", "console", "--allow-input", "--allow-output", "--allow-time"],
    { env, input: "café\r\n\n", encoding: "utf8" },
  ),
  "café\n\neof\n",
);

await check(
  standalone,
  ["--entry", "server", "--allow-output"],
  env,
  "stopped",
);
const http = join(dir, "http" + exe);
cli("build", site, "--target", "native", "--aot", "-o", "--out", http);
await check(http, [], env);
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
pub fn adapter() -> math::Bindings { math::bind(Provider) }
`,
  );
  const permission = ["--allow-adapter", id, "--allow-capability", capability];
  assert.equal(
    cli(
      "--run-wasm",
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

@effect(id: "voyd.tests.database")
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
    "--allow-adapter",
    renderer,
    "--args",
    JSON.stringify([
      "# Hello 🐇\n\n[bad](javascript:alert(1)) **ok**\n\n3. [x] done",
    ]),
  ];
  const expected = JSON.parse(cli("--run", source, ...render));
  assert.deepEqual(
    JSON.parse(cli("--run", source, "--runtime", "native", ...render)),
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
  assert.throws(() => run(), /Missing native package adapter/);
  assert.throws(
    () => run("--allow-adapter", id),
    /Missing capability voyd.tests.database/,
  );
  assert.equal(run(...permission), "42");
  assert.deepEqual(JSON.parse(run(...render)), expected);
  assert.throws(
    () => run("--entry", "combined", ...permission),
    /Missing native package adapter/,
  );
  assert.equal(
    run("--entry", "combined", ...permission, "--allow-adapter", renderer),
    "42",
  );

  // A startup grant cannot be borrowed by a request. The successful
  // request calls the sync provider again after a real asynchronous wait.
  const entry = ["--entry", "server"];
  await check(image, [...entry, ...permission], env, undefined, async (get) => {
    assert.equal((await get("/price/7")).status, 500);
  });
  await check(
    image,
    [...entry, "--request-adapter", id, "--request-capability", capability],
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
  const proc = spawn(cmd, [...args, "--port", "0", "--no-openapi"], {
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
    assert.equal((await get("/openapi.json")).status, 404);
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
