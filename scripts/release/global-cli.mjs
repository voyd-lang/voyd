import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, repoRoot, writeJson } from "./manifest.mjs";
import { installArchives, offlineNpm } from "./local-packages.mjs";

// A checkout may have the same version as a different published compiler.
// Build a relocatable package containing the entire locked production graph.
export function installGlobalCli({
  prefix,
  pinNode = false,
  checkout = repoRoot,
} = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "voyd-global-"));
  try {
    installArchives(root, ["@voyd-lang/cli", "@voyd-lang/auth"]);
    const cli = join(root, "bundle");
    renameSync(join(root, "node_modules/@voyd-lang/cli"), cli);
    renameSync(join(root, "node_modules"), join(cli, "node_modules"));
    const manifest = join(cli, "package.json");
    const pkg = readJson(manifest);
    // vx-ssr links its Voyd auth sources from this private snapshot.
    pkg.dependencies["@voyd-lang/auth"] = pkg.version;
    pkg.bundleDependencies = Object.keys(pkg.dependencies);
    // Only the private install gets a path. The shared Git directory outlives
    // individual worktrees, including the one running this installer.
    if (existsSync(join(checkout, ".git"))) {
      const git = spawnSync(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd: checkout, encoding: "utf8" },
      );
      if (git.status === 0) pkg.voydGitDir = git.stdout.trimEnd();
    }
    writeJson(manifest, pkg);
    if (pinNode) {
      if (process.platform === "win32" || /\s/.test(process.execPath))
        throw new Error(
          "--pin-node requires a POSIX Node path without whitespace",
        );
      for (const bin of Object.values(pkg.bin)) {
        const file = join(cli, bin);
        const source = readFileSync(file, "utf8");
        writeFileSync(
          file,
          source.replace(/^#!.*/, () => "#!" + process.execPath),
        );
      }
    }
    const [archive] = JSON.parse(offlineNpm(root, cli, ["pack", "--json"]));
    const args = prefix ? ["--prefix", prefix] : [];
    const npm = (...cmd) =>
      offlineNpm(root, root, [...cmd, "--global", ...args]);
    npm("install", "--no-audit", "--no-fund", join(cli, archive.filename));
    console.log(
      `Installed ${pkg.name}@${pkg.version} (voyd, vt) under ${npm("prefix").trim()}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
