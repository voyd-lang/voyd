import fs from "node:fs";
import path from "node:path";
import {
  parseReleaseArgs,
  readTargetPackageJson,
  repoRoot,
} from "./manifest.mjs";
import { nextVersion } from "./versions.mjs";

// Read the same typed inputs during dispatch and on the Actions runner.
// Fail before the first package is published if any input is unusable.
export function releaseRequest(input) {
  const { targetNames } = parseReleaseArgs(
    input.targets === "--all" ? ["--all"] : ["--targets", input.targets],
  );
  if (
    typeof input.dry_run !== "boolean" ||
    typeof input.github_release !== "boolean"
  ) {
    throw new Error("Expected explicit dry_run and github_release flags.");
  }
  if (!/^[a-zA-Z][\w.-]*$/.test(input.npm_tag ?? "")) {
    throw new Error("Invalid npm distribution tag.");
  }
  const versions = new Set(
    targetNames.map((name) => readTargetPackageJson(name).version),
  );
  const version = versions.size === 1 ? [...versions][0] : undefined;
  if (input.vscode_release) {
    if (!targetNames.includes("voyd-vscode"))
      throw new Error("Select voyd-vscode for an extension release.");
    validateExtensionVersion(input.vscode_release);
  }

  const dryRun = input.dry_run;
  const publish = {
    targetNames,
    dryRun,
    tag: input.npm_tag,
    extensionRelease: input.vscode_release,
  };
  if (!input.github_release || dryRun) return publish;
  const tag = input.github_tag || (version && "v" + version);
  if (
    !tag ||
    !/^[\w][\w+.-]*$/.test(tag) ||
    tag.includes("..") ||
    tag.endsWith(".") ||
    tag.endsWith(".lock")
  ) {
    throw new Error("Supply a valid --github-tag when target versions differ.");
  }
  const file = input.github_release_notes_file;
  if (file) {
    const absolute = fs.realpathSync(path.resolve(repoRoot, file));
    const relative = path.relative(repoRoot, absolute);
    if (
      path.isAbsolute(file) ||
      relative.startsWith(".." + path.sep) ||
      !fs.statSync(absolute).isFile()
    ) {
      throw new Error("Release notes must be a repository-relative file.");
    }
  }
  const title = input.github_release_title || "Voyd " + tag.replace(/^v/, "");
  const notes = input.github_release_notes;
  const args = file
    ? ["--notes-file", file]
    : notes
      ? ["--notes", notes]
      : ["--generate-notes"];
  return { ...publish, github: { tag, title, args } };
}

export function validateExtensionVersion(value) {
  if (["major", "minor", "patch"].includes(value)) return;
  nextVersion({ version: value });
}
