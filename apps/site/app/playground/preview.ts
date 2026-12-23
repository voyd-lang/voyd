import type { Client } from "./client";
import type { Problem, Response } from "./protocol";

export async function renderPreview({
  container,
  client,
  preview,
  report,
  write,
}: {
  container: HTMLElement;
  client: Client;
  preview: Extract<Response, { kind: "view" }>;
  report: (problem: Problem) => void;
  write: (text: string) => void;
}) {
  const { createVoydVxAppRuntime, mountVxApp } =
    await import("@voyd-lang/vx-dom/browser");
  const app = createVoydVxAppRuntime({
    initialModel: preview.initialModel,
    withEvent: preview.withEvent,
    host: {
      async run({ entryName, args }) {
        const result = await client.send({ action: "call", entryName, args });
        if (result.output) write(result.output);
        if (result.kind === "value") return result.value;
        if (result.kind === "failure")
          throw new PreviewError(result.problems[0]);
        throw new Error("Expected a VX value.");
      },
    },
  });
  return mountVxApp({
    container,
    app,
    onError: (error) => report(previewProblem(error)),
  });
}

export const previewProblem = (error: unknown): Problem =>
  error instanceof PreviewError
    ? error.problem
    : {
        message: error instanceof Error ? error.message : String(error),
      };

class PreviewError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.message);
  }
}
