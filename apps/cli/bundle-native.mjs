// The release inspector and the npm build use the same, explicit source
// list. Never ship a target directory, a developer's app or a test harness.
import { createHash } from "node:crypto";
import {
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const source = resolve(import.meta.dirname, "../../native");
const cli = import.meta.dirname;

export function nativeFiles() {
  const names = globSync(
    [
      "Cargo.toml",
      "Cargo.lock",
      "templates/*.rs",
      "crates/*/Cargo.toml",
      "crates/*/build.rs",
      "crates/*/src/**/*.rs",
      "crates/auth-client/README.md",
      "crates/runtime/src/standard.generated.json",
    ],
    { cwd: source },
  )
    .map((name) => name.replaceAll("\\", "/"))
    .sort();
  const hash = createHash("sha256");
  const files = new Map();
  for (const name of names) {
    const content = readFileSync(join(source, name));
    hash.update(name).update("\0").update(content).update("\0");
    files.set("dist/native/" + name, content);
  }
  files.set("dist/native/revision", Buffer.from(hash.digest("hex") + "\n"));
  return files;
}

if (import.meta.main) {
  rmSync(join(cli, "dist/native"), { recursive: true, force: true });
  for (const [path, content] of nativeFiles()) {
    const file = join(cli, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}
