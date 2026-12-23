#!/usr/bin/env node
import { createCli } from "./commands.js";
import { reportError } from "./diagnostics.js";

const cli = createCli();
try {
  await cli.parseAsync(process.argv);
} catch (error) {
  const { debug, runWasm } = cli.opts();
  reportError(error, { debug, showSource: !runWasm });
  process.exitCode = 1;
}
