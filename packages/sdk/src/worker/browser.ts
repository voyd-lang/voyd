import { workerSource } from "../worker.generated.js";
import { isolated } from "./owner.js";

export const isolate = isolated((receive, fail) => {
  const url = URL.createObjectURL(
    new Blob([workerSource, "\nVoydWorker.serve(self);"], {
      type: "text/javascript",
    }),
  );
  try {
    const worker = new Worker(url, { name: "Voyd sandbox" });
    worker.onmessage = ({ data }) => receive(data);
    worker.onerror = (event) =>
      fail(
        event.error ??
          new Error(event.message || "Voyd worker failed to start"),
      );
    worker.onmessageerror = () =>
      fail(new Error("Invalid Voyd worker message"));
    return {
      send: (message) => worker.postMessage(message),
      terminate: () => worker.terminate(),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
});
