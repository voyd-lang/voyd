import { parseReleaseArgs } from "./manifest.mjs";
import { runReleaseCheck } from "./runner.mjs";

const { targetNames } = parseReleaseArgs(process.argv.slice(2));
runReleaseCheck(targetNames);
