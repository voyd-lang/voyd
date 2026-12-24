import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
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
console.log("Native CLI, portable artifact and standalone images passed");

async function check(cmd, args, environment, cleanup) {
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
