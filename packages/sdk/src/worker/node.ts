import { Worker } from "node:worker_threads";
import { workerSource } from "../worker.generated.js";
import { isolated } from "./owner.js";

export const isolate = isolated((receive, fail) => {
  const worker = new Worker(
    workerSource +
      "\nVoydWorker.serve(require('node:worker_threads').parentPort);",
    {
      name: "Voyd sandbox",
      eval: true,
      execArgv: [],
    },
  );
  worker.on("message", receive);
  worker.on("messageerror", fail);
  worker.on("error", fail);
  worker.on("exit", (code) =>
    fail(new Error("Voyd worker exited with code " + code)),
  );
  return {
    send: (message) => worker.postMessage(message),
    terminate: () => {
      void worker.terminate();
    },
  };
});
