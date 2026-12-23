import type { ContinuationBackend } from "./backend.js";
import { planFlow } from "./flow.js";
import { frames } from "./frames.js";
import { guards } from "./guards.js";
import { handlers } from "./handlers.js";
import { inheritance } from "./inherit.js";
import { requests } from "./requests.js";
import { transfer } from "./transfer.js";
import { emitResumable, emitTargets } from "./emit.js";

export const gcContinuations: ContinuationBackend = {
  prepare({ fn, suspends, register }) {
    const flow = planFlow(fn, suspends);
    for (const { items, exit } of flow.blocks) {
      items.forEach(register);
      switch (exit.kind) {
        case "jump":
          break;
        case "return":
          register(exit.value);
          break;
        case "branch":
          register(exit.condition);
          break;
        case "suspend":
        case "tail":
          register(exit.call);
          break;
      }
    }
    return (runtime, locations) =>
      emitResumable({ runtime, fn, flow, locations });
  },
  helpers(program) {
    const count = program.bodies.length;
    return [
      transfer(count),
      frames(program, count),
      guards(program, count),
      handlers(program),
      inheritance(program),
      requests(program),
    ].join("\n");
  },
  finish: emitTargets,
};
