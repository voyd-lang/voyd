/** Half-open source offsets are UTF-16 code units, as in JS and the LSP. */
export type Span = { file: string; start: number; end: number };
export type Diagnostic = {
  code: string;
  phase: "parse" | "resolve" | "type" | "emit";
  severity: "error" | "warning";
  message: string;
  /** At EOF, a delimiter an editor can append to complete this construct. */
  expectedEnd?: string;
  span: Span;
};

export class CompileError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
  }
}
export function fail(span: Span, message: string, code = "type"): never {
  const phase = code.startsWith("parse")
    ? "parse"
    : code.startsWith("resolve")
      ? "resolve"
      : code.startsWith("emit")
        ? "emit"
        : "type";
  throw new CompileError({ code, message, phase, span, severity: "error" });
}

export type SourceFile = { file: string; source: string };
