import fs from "node:fs";
import path from "node:path";
import {
  flag,
  parseReleaseArgs,
  readTargetPackageJson,
  repoRoot,
  textOption,
} from "./manifest.mjs";
import { releaseRequest } from "./request.mjs";
import {
  assertCleanWorktree,
  assertNpmTargetsAlreadyPublished,
  read,
  run,
} from "./runner.mjs";

const options = parseReleaseArgs(process.argv.slice(2), {
  "dry-run": flag,
  "skip-github-release": flag,
  "github-tag": textOption,
  "github-release-title": textOption,
  "github-release-notes": textOption,
  "github-release-notes-file": textOption,
  "notes-file": textOption,
  "vscode-release": textOption,
  tag: textOption,
});
const { targetNames } = options;
const versions = new Set(
  targetNames.map((name) => readTargetPackageJson(name).version),
);
const defaultFile = "docs/release/v" + [...versions][0] + "-notes.md";
const useDefault =
  versions.size === 1 &&
  !options["github-release-notes"] &&
  fs.existsSync(path.join(repoRoot, defaultFile));
const inputs = {
  targets: options.all ? "--all" : targetNames.join(","),
  dry_run: !!options["dry-run"],
  npm_tag: options.tag ?? "latest",
  vscode_release: options["vscode-release"],
  github_release: !options["dry-run"] && !options["skip-github-release"],
  github_tag: options["github-tag"],
  github_release_title: options["github-release-title"],
  github_release_notes: options["github-release-notes"],
  github_release_notes_file:
    options["github-release-notes-file"] ??
    options["notes-file"] ??
    (useDefault ? defaultFile : undefined),
};
releaseRequest(inputs);
assertCleanWorktree();
if (read("git", ["branch", "--show-current"]) !== "main") {
  throw new Error("Dispatch releases from main.");
}
run("git", ["fetch", "origin", "main", "--tags"]);
if (
  read("git", ["rev-parse", "HEAD"]) !==
  read("git", ["rev-parse", "origin/main"])
) {
  throw new Error("Update main from origin before dispatching a release.");
}
if (!inputs.dry_run) {
  if (targetNames.includes("voyd-vscode")) {
    const secrets = read("gh", [
      "secret",
      "list",
      "--app",
      "actions",
      "-R",
      "voyd-lang/voyd",
    ]);
    if (!/^VSCE_PAT(?:\s|$)/m.test(secrets))
      throw new Error("Configure the VSCE_PAT repository secret first.");
  }
  assertNpmTargetsAlreadyPublished(targetNames);
}
const fields = Object.entries(inputs)
  .filter(([, value]) => value !== undefined)
  .flatMap(([key, value]) => ["--raw-field", key + "=" + value]);
run("gh", ["workflow", "run", "release.yml", "--ref", "main", ...fields]);
