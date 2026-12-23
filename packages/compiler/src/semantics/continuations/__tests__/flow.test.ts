import { describe, expect, it } from "vitest";
import { parse, type Handler } from "../../../parser/index.js";
import { CompileError } from "../../../source.js";
import { checkContinuation } from "../../continuations.js";

// Keep these control-flow tests independent of type resolution and codegen.
// The portable suites own the full semantics of performing an operation.
function clause(mode: Handler["mode"], body: string) {
  const source = [
    "fn sample()",
    "  try",
    "    Job::run()",
    `  Job::run(${mode}):`,
    ...body.split("\n").map((line) => "    " + line),
  ].join("\n");
  const [fn] = parse({ source, file: "handler.voyd" }).declarations;
  const attempt =
    fn.kind === "fn" && fn.body?.kind === "block" && fn.body.items[0];
  if (!attempt || attempt.kind !== "try")
    throw new Error("Expected a try expression");
  return { source, handler: attempt.handlers[0] };
}

function rejectedAt(mode: Handler["mode"], body: string) {
  const { source, handler } = clause(mode, body);
  try {
    checkContinuation(handler);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    const { code, span } = error.diagnostic;
    expect(code).toBe("effect");
    return source.slice(span.start, span.end).trim();
  }
  throw new Error("Expected an invalid continuation use");
}

describe("continuation data flow", () => {
  it("keeps mutually exclusive paths separate up to their join", () => {
    checkContinuation(
      clause("resume", "if ok:\n  return resume(1)\nresume(2)").handler,
    );
    checkContinuation(
      clause("resume", "match x\n  A: resume(1)\n  B: resume(2)").handler,
    );
    expect(rejectedAt("resume", "if ok:\n  resume(1)\nresume(2)")).toBe(
      "resume(2)",
    );
    expect(rejectedAt("resume", "if resume(1) then: 1 else: resume(2)")).toBe(
      "resume(2)",
    );
  });

  it("tracks short-circuit edges and visits arguments in evaluation order", () => {
    checkContinuation(
      clause("resume", "false and resume(1)\nresume(2)").handler,
    );
    expect(rejectedAt("resume", "ok or resume(1)\nresume(2)")).toBe(
      "resume(2)",
    );
    expect(rejectedAt("resume", "resume(resume(1))")).toBe("resume(resume(1))");
    expect(rejectedAt("resume", "f(b: resume(1), a: resume(2))")).toBe(
      "resume(2)",
    );
  });

  it("feeds continue and fallthrough into the next loop test, but never break", () => {
    checkContinuation(
      clause("resume", "for n in resume(1):\n  consume(n)").handler,
    );
    checkContinuation(
      clause("resume", "while ok:\n  resume(1)\n  break").handler,
    );
    expect(rejectedAt("resume", "while resume(1):\n  continue")).toBe(
      "resume(1)",
    );
    expect(rejectedAt("resume", "for n in xs:\n  resume(n)")).toBe("resume(n)");
    expect(
      rejectedAt("resume", "while ok:\n  resume(1)\n  break\nresume(2)"),
    ).toBe("resume(2)");
  });

  it("keeps loop transfers local even when nested", () => {
    const loop = "while ok:\n  while ready:\n    resume(1)\n    break";
    expect(rejectedAt("resume", loop)).toBe("resume(1)");
    checkContinuation(clause("resume", loop + "\n  break").handler);
  });

  it("propagates tail position through returns, final blocks and match arms", () => {
    const body =
      "if done:\n  return tail(0)\nmatch x\n  A: tail(1)\n  B: tail(2)";
    checkContinuation(clause("tail", body).handler);
    expect(rejectedAt("tail", "if ok:\n  tail(1)\ntail(2)")).toBe("tail(1)");
    expect(rejectedAt("tail", "let x = job()?\ntail(x)")).toBe("job()?");
    expect(rejectedAt("tail", "if ok: return 0\ntail(1)")).toBe("return 0");
  });

  it("exempts typed non-returning branches and reports the continuation binder for a missing tail", () => {
    const body = "if ok then: tail(1) else: stop()";
    const { handler } = clause("tail", body);
    checkContinuation(
      handler,
      (expr) =>
        expr.kind === "call" &&
        expr.callee.kind === "name" &&
        expr.callee.name === "stop",
    );
    expect(rejectedAt("tail", body)).toBe("tail");
    expect(rejectedAt("tail", "if ok: tail(1)")).toBe("tail");
  });

  it("keeps a nested handler's binding separate and tracks abandonment before an exit", () => {
    const inner = "try\n  Read::next()\nRead::next(resume): resume(1)";
    checkContinuation(clause("resume", inner + "\nresume(2)").handler);
    const abandoned = [
      "try",
      "  resume(1)",
      "  Read::next()",
      "  return 0",
      "Read::next(resume): 0",
      "resume(2)",
    ].join("\n");
    expect(rejectedAt("resume", abandoned)).toBe("resume(2)");
  });

  it("guards storage, shadowing and captures without treating members as bindings", () => {
    checkContinuation(clause("resume", "worker.resume(2)\nresume(3)").handler);
    expect(rejectedAt("resume", "let later = { run: resume }")).toBe("resume");
    expect(rejectedAt("resume", "let (x, resume) = pair")).toBe("resume");
    expect(rejectedAt("resume", "register() do:\n  resume(0)")).toBe("resume");
    expect(rejectedAt("resume", "tail(1)")).toBe("tail");
  });
});
