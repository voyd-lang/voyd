import { parseReleaseArgs } from "./manifest.mjs";
import { inspectDistributions } from "./archive.mjs";

const { targetNames } = parseReleaseArgs(process.argv.slice(2));
inspectDistributions(targetNames);
