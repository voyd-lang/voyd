#!/usr/bin/env node
import { createCli } from "./commands.js";
import { reportError } from "./diagnostics.js";

const cli = createCli();
try {
  await cli.parseAsync(process.argv);
} catch (error) {
  reportError(error, { debug: cli.opts().debug });
  process.exitCode = 1;
}
