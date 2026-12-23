import { readFileSync } from "node:fs";
import type { Diagnostic, Span } from "@voyd-lang/sdk";

export class CompilationFailure extends Error {
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super("Compilation failed");
  }
}

export const checkDiagnostics = (diagnostics: readonly Diagnostic[]): void => {
  if (diagnostics.some(({ severity }) => severity === "error")) {
    throw new CompilationFailure(diagnostics);
  }
  printDiagnostics(diagnostics);
};

export const reportError = (
  error: unknown,
  { debug = false, showSource = true, fallback }: {
    debug?: boolean;
    showSource?: boolean;
    fallback?: Span;
  } = {},
): void => {
  if (error instanceof CompilationFailure) {
    printDiagnostics(error.diagnostics);
    return;
  }
  if (error instanceof Error && "diagnostic" in error) {
    printDiagnostics([error.diagnostic as Diagnostic]);
    return;
  }
  const span = runtimeSpan(error) ?? fallback;
  const message = error instanceof Error ? error.toString() : String(error);
  console.error(span ? annotate(span, message, showSource) : message);
  if (debug && error instanceof Error && error.stack) console.error(error.stack);
};

export const runtimeSpan = (error: unknown): Span | undefined => {
  if (!error || typeof error !== "object" || !("span" in error)) return;
  const span = error.span as Partial<Span> | undefined;
  if (typeof span?.file === "string" && Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end)) {
    return span as Span;
  }
};

const printDiagnostics = (diagnostics: readonly Diagnostic[]): void => {
  const messages = new Set(diagnostics.map(({ severity, code, message, span }) =>
    annotate(span, `${severity} [${code}] ${message}`),
  ));
  for (const message of messages) console.error(message);
};

export const locate = (span: Span, source: string) => {
  const start = Math.max(0, Math.min(source.length, span.start));
  const before = source.slice(0, start);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineBreak = source.indexOf("\n", start);
  const text = source.slice(lineStart, lineBreak < 0 ? undefined : lineBreak).replace(/\r$/, "");
  const line = before.split("\n").length;
  const column = start - lineStart + 1;
  const width = Math.max(1, Math.min(span.end - start, text.length - column + 1));
  return { file: span.file, line, column, text, width };
};

const annotate = (span: Span, message: string, showSource = true): string => {
  // A separately supplied Wasm module controls its metadata. Only read
  // source locations originating from the compiler invoked in this run.
  const location = `${span.file}@${span.start} ${message}`;
  if (!showSource) return location;
  try {
    const { file, line, column, text, width } = locate(span, readFileSync(span.file, "utf8"));
    const gutter = `${line} | `;
    const padding = text.slice(0, column - 1).replace(/[^\t]/gu, " ");
    return [
      `${file}:${line}:${column} ${message}`,
      gutter + text,
      `${" ".repeat(gutter.length - 2)}| ${padding}${"^".repeat(width)}`,
    ].join("\n");
  } catch {
    return location;
  }
};
