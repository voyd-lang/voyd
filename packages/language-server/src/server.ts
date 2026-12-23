#!/usr/bin/env node
import { createConnection } from "vscode-languageserver/lib/node/main.js";
import { startServer } from "./service.js";

startServer(
  process.argv.length > 2
    ? createConnection()
    : createConnection(process.stdin, process.stdout),
);
