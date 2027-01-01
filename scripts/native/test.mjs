// Opt-in because the ordinary JS correctness lane needs no Rust toolchain.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const cwd = resolve(import.meta.dirname, "../..");
const dir = mkdtempSync(join(tmpdir(), "voyd-native-test-"));
const env = { ...process.env, VOYD_NATIVE_FIXTURES: dir };
const run = (bin, args) =>
  execFileSync(bin, args, { cwd, env, stdio: "inherit" });
const fixture = (script) =>
  run(process.execPath, [
    "--conditions=voyd-source",
    "--import",
    "tsx",
    script,
    dir,
  ]);

try {
  run(process.execPath, ["scripts/native/abi.mjs", "--check"]);
  fixture("scripts/portable/compile.mjs");
  fixture("scripts/native/fixtures.mjs");
  run(process.execPath, [
    "apps/cli/bin/vt.js",
    "generate",
    "adapter",
    "tests/integration/fixtures/runtime/src",
    "--out",
    join(dir, "generated"),
  ]);
  run("cargo", [
    "test",
    "--locked",
    "--release",
    "--workspace",
    "--manifest-path",
    "native/Cargo.toml",
    "--",
    "--include-ignored",
  ]);
  fixture("scripts/native/storage.mjs");
  fixture("scripts/native/auth.mjs");
  fixture("scripts/native/auth-web.mjs");
  fixture("scripts/native/auth-oidc.mjs");
  run(process.execPath, ["scripts/native/cli.mjs", dir]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
