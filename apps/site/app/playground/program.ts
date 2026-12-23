import {
  createSdk,
  type CompileSuccessResult,
  type EffectHandler,
  type Span,
} from "@voyd-lang/sdk/browser";
import {
  entryPath,
  outputLimit,
  type Problem,
  type Request,
  type Response,
} from "./protocol";

/** One browser compiler per worker. Only a running VX preview retains its program. */
export function createSession() {
  const sdk = createSdk({ compilerCache: "memory" });
  let preview: CompileSuccessResult | undefined;
  let source = "";

  return async (request: Request): Promise<Response> => {
    let output = "";
    const write: EffectHandler = (control, text) => {
      if (typeof text !== "string") throw new Error("Expected text output.");
      if (output.length + text.length > outputLimit)
        throw new Error("Text output limit reached.");
      output += text;
      return control.resume();
    };
    const handlers = { "voyd.std.output.write": write };

    try {
      if (request.action === "call") {
        if (!preview) throw new Error("Run the program to start a preview.");
        const { entryName, args } = request;
        const value = await preview.run({ entryName, args, handlers });
        return { kind: "value", value, output };
      }

      source = request.source;
      preview = undefined;
      const program = await sdk.compile({
        source,
        entryPath,
        optimize: request.optimize,
        includeTests: request.action === "test",
      });
      if (!program.success) {
        const problems = program.diagnostics.map(({ code, span, message }) =>
          describe({ message: code + " · " + message, span }, source),
        );
        return { kind: "failure", problems, output };
      }

      if (request.action === "test") {
        const summary = await program.runTests({ handlers });
        const cases = summary.results.map(({ test, status, error }) => ({
          title: test.title,
          failure: status === "failed" ? describe(error, source) : undefined,
        }));
        return { kind: "tests", cases, output };
      }

      const entries = program.artifact.exports;
      if (entries.main) {
        const value = await program.run({ entryName: "main", handlers });
        return { kind: "value", value, output };
      }
      if (entries.init && entries.update && entries.view) {
        const initialModel = await program.run({ entryName: "init", handlers });
        preview = program;
        return {
          kind: "view",
          initialModel,
          withEvent: entries.update.params.length === 3,
          output,
        };
      }
      throw new Error(
        "Export main() to run a program, or init(), update() and view() for a VX preview.",
      );
    } catch (error) {
      return { kind: "failure", problems: [describe(error, source)], output };
    }
  };
}

function describe(error: unknown, source: string): Problem {
  if (typeof error !== "object" || !error || !("message" in error))
    return { message: String(error) };
  const message =
    error instanceof Error ? error.toString() : String(error.message);
  if (!("span" in error) || !error.span) return { message };
  const span = error.span as Span;
  if (span.file !== entryPath) return { message, span };
  const prefix = source.slice(0, span.start);
  return {
    message,
    span,
    line: prefix.split("\n").length,
    column: prefix.length - prefix.lastIndexOf("\n"),
  };
}
