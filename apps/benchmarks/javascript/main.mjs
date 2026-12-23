import { measureFrames } from "../runner/node-ray.mjs";
import { render } from "./ray.mjs";
import { serve } from "./server.mjs";

if (process.argv[2] === "server") serve();
else measureFrames(render);
