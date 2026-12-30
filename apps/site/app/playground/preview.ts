import type { Client } from "./client";
import { outputLimit, type Problem, type Response } from "./protocol";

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
  const { createVoydVxAppRuntime, mountVxApp, mountVxProgram } =
    await import("@voyd-lang/vx-dom/browser");
  if ("module" in preview) {
    const { programFromModule } =
      await import("@voyd-lang/sdk/selfhost/browser");
    const { grant } = await import("@voyd-lang/sdk/grants");
    const app = mountVxProgram({
      container,
      program: programFromModule(preview.module),
      isolation: "worker",
      services: ["time", "canvas-draw", "canvas-measure"],
      allowImages: false,
      limits: { maxOutputBytes: outputLimit, maxTasks: 10_000 },
      grants: [grant.output(write)],
      onError: (error) => report(previewProblem(error)),
    });
    return {
      dispose() {
        void app.dispose().catch(() => {});
      },
    };
  }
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
    allowImages: false,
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
