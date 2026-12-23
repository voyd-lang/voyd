import type { Inbound, Outbound } from "../playground/protocol";

// Install the listener synchronously. Binaryen uses top-level await, and
// browsers can deliver the first message while its module is initializing.
const session = import("../playground/program").then(({ createSession }) =>
  createSession(),
);

self.addEventListener("message", async ({ data }: MessageEvent<Inbound>) => {
  try {
    const run = await session;
    const response = await run(data.request);
    self.postMessage({ id: data.id, response } satisfies Outbound);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({
      id: data.id,
      response: { kind: "failure", problems: [{ message }], output: "" },
    } satisfies Outbound);
  }
});
