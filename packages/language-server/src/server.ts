#!/usr/bin/env node
import { createConnection } from "vscode-languageserver/node";
import { startServer } from "./service.js";

startServer(
  process.argv.length > 2
    ? createConnection()
    : createConnection(process.stdin, process.stdout),
);
