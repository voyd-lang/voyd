import { parseArgs } from "node:util";
import { assertReleaseTargetCoverage, flag, textOption } from "./manifest.mjs";
import { validateExtensionVersion } from "./request.mjs";
import {
  assertCleanWorktree,
  runReleaseCheck,
  publishExtension,
} from "./runner.mjs";

const { values } = parseArgs({
  options: { release: textOption, "dry-run": flag },
});
assertReleaseTargetCoverage();
assertCleanWorktree();
validateExtensionVersion(values.release);
runReleaseCheck(["voyd-vscode"]);
if (!values["dry-run"]) publishExtension(values.release);
