import * as app from "./app.mjs";
import { startNode } from "../requests/start.mjs";
import { measureFrames } from "../runner/node-ray.mjs";

export function server() {
  app.serve();
}

export function requests() {
  return startNode(app.serve, process.argv[2]);
}

export function ray() {
  measureFrames(app.render);
}
