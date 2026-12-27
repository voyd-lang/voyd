#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pkg from "../package.json" with { type: "json" };
import { launch } from "./launch.js";

const checkout = pkg.voydGitDir && activeCheckout(pkg.voydGitDir);
if (checkout && process.env.VOYD_USE_DIST !== "1") {
  // Use the selected tree's launcher, tsconfig and dependencies together.
  await import(pathToFileURL(join(checkout, "apps/cli/bin/vt.js")).href);
} else {
  await launch({ preferSource: true });
}

function activeCheckout(gitDir) {
  let root = realpathSync(process.cwd());
  while (!existsSync(join(root, ".git"))) {
    if (dirname(root) === root) return;
    root = dirname(root);
  }

  // Never run a lookalike launcher in an arbitrary project. Ask the
  // installing repository which paths it currently has registered.
  const list = spawnSync(
    "git",
    ["--git-dir", gitDir, "worktree", "list", "--porcelain", "-z"],
    { cwd: gitDir, encoding: "utf8" },
  );
  if (list.status !== 0) return;
  for (const record of list.stdout.split("\0\0")) {
    const [path, ...fields] = record.split("\0");
    if (
      !path.startsWith("worktree ") ||
      fields.some((f) => f.startsWith("prunable"))
    )
      continue;
    if (resolve(path.slice("worktree ".length)) === root) return root;
  }
}
