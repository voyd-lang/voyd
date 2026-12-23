import { flag, parseReleaseArgs, textOption } from "./manifest.mjs";
import { assertCleanWorktree, read, run, runReleaseCheck } from "./runner.mjs";
import { versionedFiles, versionSelectedTargets } from "./versions.mjs";

const options = parseReleaseArgs(process.argv.slice(2), {
  bump: textOption,
  version: textOption,
  "commit-message": textOption,
  "no-commit": flag,
});
assertCleanWorktree();
const branch = read("git", ["branch", "--show-current"]);
if (!branch || branch === "main")
  throw new Error("Prepare releases on a separate branch.");

const versions = versionSelectedTargets(options);
const changes = versionedFiles(
  read("git", ["diff", "--name-only", "-z", "--"]),
);
runReleaseCheck(options.targetNames);
run("git", ["add", "--", ...changes]);
if (!options["no-commit"]) {
  const message =
    options["commit-message"] ??
    "Prepare Voyd " + versions.join(", ") + " release";
  run("git", ["commit", "-m", message]);
}
