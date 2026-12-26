import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost/browser";
import compilerUrl from "@voyd-lang/sdk/selfhost/compiler.wasm?url";
import runtimeUrl from "@voyd-lang/sdk/selfhost/runtime.wasm?url";
import { createSession } from "../playground/program";
import type { Inbound, Outbound } from "../playground/protocol";

// A failed network request is reported to the caller and may be retried.
let session: Promise<ReturnType<typeof createSession>> | undefined;

function loadSession() {
  return loadSelfHostedCompiler({ compilerUrl, runtimeUrl }).then(
    createSession,
    (error) => {
      session = undefined;
      throw error;
    },
  );
}

self.addEventListener("message", async ({ data }: MessageEvent<Inbound>) => {
  try {
    const run = await (session ??= loadSession());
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
