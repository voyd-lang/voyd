import { spawnSync } from "node:child_process";
import {
  existsSync,
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";

// Exercise exactly the files shipped by the package, without checkout src.
// A temporary sibling directory resolves the same built workspace dependencies.
const dir = mkdtempSync(resolve(import.meta.dirname, "../../.dist-smoke-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("executes both installed bins with only package metadata, bin and dist", () => {
  for (const name of ["package.json", "dist", "bin"]) {
    cpSync(resolve(import.meta.dirname, "../..", name), join(dir, name), {
      recursive: true,
    });
  }
  for (const file of [
    "Cargo.lock",
    "Cargo.toml",
    "crates/auth/src/bin/voyd-auth.rs",
    "crates/auth-client/README.md",
    "crates/storage/src/lib.rs",
    "crates/image/build.rs",
    "crates/runner/src/main.rs",
    "crates/runner/src/auth.rs",
    "crates/runner/src/policy/wire.rs",
    "crates/storage/src/lib.rs",
    "crates/auth/src/lib.rs",
    "crates/web/src/generated.rs",
    "crates/runtime/src/standard.generated.json",
    "crates/runtime/src/grants/standard.rs",
    "revision",
  ]) {
    expect(existsSync(join(dir, "dist/native", file)), file).toBe(true);
  }
  expect(existsSync(join(dir, "dist/native/target"))).toBe(false);
  const file = join(dir, "main.voyd");
  writeFileSync(
    file,
    'pub fn main() -> i32 = 9\ntest "packaged"\n  assert(main() == 9)\n',
  );
  const run = (bin: string, ...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [join(dir, "bin", bin), ...args, file],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const policy = join(dir, "grants.json");
  writeFileSync(policy, '{"grants":["time.sleep"],"limits":{"maxTasks":0}}');
  expect(run("voyd.js", "run", "--grants", policy)).toBe("9");
  expect(run("vt.js", "test", "--exact", "packaged")).toContain(
    "PASS packaged",
  );
});
