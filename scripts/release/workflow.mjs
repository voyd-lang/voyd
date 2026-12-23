import { inspectDistributions } from "./archive.mjs";
import { sortNpmTargetsForPublish } from "./manifest.mjs";
import { releaseRequest } from "./request.mjs";
import {
  assertCleanWorktree,
  assertNpmTargetsAlreadyPublished,
  publishExtension,
  read,
  run,
  runReleaseCheck,
} from "./runner.mjs";

const { targetNames, dryRun, tag, extensionRelease, github } = releaseRequest(
  JSON.parse(process.env.VOYD_RELEASE_INPUTS),
);
const stage = process.argv[2];
if (stage === "check") {
  assertCleanWorktree();
  runReleaseCheck(targetNames);
} else if (stage === "publish") {
  if (
    process.env.GITHUB_REF !== "refs/heads/main" ||
    process.env.GITHUB_ACTIONS !== "true"
  ) {
    throw new Error("Run release:publish from main to dispatch a release.");
  }
  assertCleanWorktree();
  inspectDistributions(targetNames);
  if (!dryRun) {
    if (targetNames.includes("voyd-vscode") && !process.env.VSCE_PAT) {
      throw new Error("Configure VSCE_PAT before publishing voyd-vscode.");
    }
    assertNpmTargetsAlreadyPublished(targetNames);
  }
  const head = read("git", ["rev-parse", "HEAD"]);
  if (github && read("git", ["tag", "--list", github.tag])) {
    const revision = read("git", [
      "rev-parse",
      "refs/tags/" + github.tag + "^{commit}",
    ]);
    if (revision !== head)
      throw new Error("The requested GitHub tag belongs to another commit.");
  }

  // All build, test and package checks finished in the previous step. Publish
  // those exact files without invoking another clean/build in prepack.
  for (const name of sortNpmTargetsForPublish(targetNames)) {
    const args = [
      "publish",
      "--workspace",
      name,
      "--tag",
      tag,
      "--access",
      "public",
      "--ignore-scripts",
    ];
    if (dryRun) args.push("--dry-run");
    run("npm", args);
  }
  if (targetNames.includes("voyd-vscode") && !dryRun)
    publishExtension(extensionRelease);
  if (github) {
    run("gh", [
      "release",
      "create",
      github.tag,
      "--target",
      head,
      "--title",
      github.title,
      ...github.args,
    ]);
  }
} else {
  throw new Error("Expected release workflow stage check or publish.");
}
