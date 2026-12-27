import { parseReleaseArgs } from "./manifest.mjs";
import { runReleaseCheck } from "./runner.mjs";

const { targetNames } = parseReleaseArgs([
  "--target",
  process.env.npm_package_name ?? "",
]);
runReleaseCheck(targetNames);
