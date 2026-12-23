import { execFileSync } from "node:child_process";
import { inspectDistributions, checkAdapterBindings } from "./archive.mjs";
import {
  repoRoot,
  resolveTargetCwd,
  sortNpmTargetsForPublish,
} from "./manifest.mjs";

// The whole repository uses the same compiler and bundled standard library.
// Always run the complete correctness suite, even for a partial release.
export function runReleaseCheck(targetNames) {
  for (const script of ["clean", "build", "check", "test:uncached"]) {
    const args = ["run", script];
    if (script === "build") args.push("--", "--force");
    run("npm", args);
  }
  if (targetNames.includes("voyd-vscode")) {
    run("npm", ["run", "--workspace", "voyd-vscode", "package"]);
  }
  checkAdapterBindings(targetNames);
  inspectDistributions(targetNames);
}

export function run(command, args, cwd = repoRoot) {
  process.stdout.write("\n[release] " + [command, ...args].join(" ") + "\n");
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

export function read(command, args) {
  const result = execFileSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return args.includes("-z") ? result : result.trim();
}

export function assertCleanWorktree() {
  if (read("git", ["status", "--porcelain"])) {
    throw new Error("Release operations require a clean checkout.");
  }
}

export function assertNpmTargetsAlreadyPublished(targetNames) {
  for (const name of sortNpmTargetsForPublish(targetNames)) {
    try {
      read("npm", ["view", name, "version"]);
    } catch (cause) {
      throw new Error(
        "Unable to verify " +
          name +
          " on npm. Check registry connectivity and package setup.",
        { cause },
      );
    }
  }
}

export function publishExtension(release) {
  if (!process.env.VSCE_PAT)
    throw new Error("Publishing voyd-vscode requires VSCE_PAT.");
  const args = release
    ? [release, "--no-dependencies"]
    : ["--packagePath", "dist/voyd-vscode.vsix"];
  run(
    "npx",
    ["--no-install", "vsce", "publish", ...args],
    resolveTargetCwd("voyd-vscode"),
  );
}
