import { readFileSync } from "node:fs";
import { UnhandledCapabilityError } from "@voyd-lang/sdk/js-host";
import { formatVoydStack } from "@voyd-lang/sdk";
import type {
  Analysis,
  CompileResult,
  CompileSuccessResult,
  Diagnostic,
  Span,
} from "@voyd-lang/sdk";

type Sources = Analysis["sources"];

/** Preserve the exact graph (including bundled sources) that emitted a failing instruction. */
export class InvocationFailure extends Error {
  constructor(
    cause: unknown,
    readonly sources: Sources,
    readonly wasm: Uint8Array,
  ) {
    super("Voyd execution failed", { cause });
  }
}

export class CompilationFailure extends Error {
  constructor(
    readonly diagnostics: readonly Diagnostic[],
    readonly sources?: Sources,
  ) {
    super("Compilation failed");
  }
}

export function checkCompilation(
  result: CompileResult,
): asserts result is CompileSuccessResult {
  const {
    diagnostics,
    analysis: { sources },
  } = result;
  if (!result.success) throw new CompilationFailure(diagnostics, sources);
  checkDiagnostics(diagnostics, sources);
}

export const checkDiagnostics = (
  diagnostics: readonly Diagnostic[],
  sources?: Sources,
): void => {
  if (diagnostics.some(({ severity }) => severity === "error")) {
    throw new CompilationFailure(diagnostics, sources);
  }
  printDiagnostics(diagnostics, sources);
};

export const reportError = (
  failure: unknown,
  {
    debug = false,
    showSource = true,
    fallback,
    sources = failure instanceof InvocationFailure
      ? failure.sources
      : undefined,
    wasm = failure instanceof InvocationFailure ? failure.wasm : undefined,
    request = false,
  }: {
    debug?: boolean;
    showSource?: boolean;
    fallback?: Span;
    sources?: Sources;
    wasm?: Uint8Array;
    request?: boolean;
  } = {},
): void => {
  const error = failure instanceof InvocationFailure ? failure.cause : failure;
  if (error instanceof CompilationFailure) {
    printDiagnostics(error.diagnostics, error.sources, showSource);
    return;
  }
  if (error instanceof Error && "diagnostic" in error) {
    printDiagnostics([error.diagnostic as Diagnostic], sources, showSource);
    return;
  }
  const span = runtimeSpan(error) ?? fallback;
  const message =
    debug && error instanceof Error
      ? showSource && wasm
        ? formatVoydStack(error, wasm)
        : (error.stack ?? String(error))
      : String(error);
  console.error(
    span ? annotate(span, message, { sources, showSource }) : message,
  );
  if (error instanceof UnhandledCapabilityError) {
    const grant = grantOption(error, request);
    if (grant) console.error(`To grant this access, use ${grant}`);
  }
};

const grantOption = (
  { operation, missingCapability }: UnhandledCapabilityError,
  request: boolean,
): string | undefined => {
  const prefix = request ? "--request" : "--allow";
  const optionId = (id: string) =>
    /^[a-zA-Z0-9.][a-zA-Z0-9_@./:-]*$/.test(id) ? id : "<id>";
  if (missingCapability)
    return `${prefix}-capability ${optionId(missingCapability)}`;
  if (operation?.external)
    return `${prefix}-adapter ${optionId(operation.external)}`;
  switch (operation?.id) {
    case "voyd.std.output.write":
      return `${prefix}-output`;
    case "voyd.std.input.read_line":
      return request ? undefined : "--allow-input";
    case "voyd.std.time.sleep":
    case "voyd.std.time.monotonic_now":
    case "voyd.std.time.system_now":
      return `${prefix}-time`;
  }
};

export const runtimeSpan = (error: unknown): Span | undefined => {
  if (!error || typeof error !== "object" || !("span" in error)) return;
  const span = error.span as Partial<Span> | undefined;
  if (
    typeof span?.file === "string" &&
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end)
  ) {
    return span as Span;
  }
};

const printDiagnostics = (
  diagnostics: readonly Diagnostic[],
  sources?: Sources,
  showSource = true,
): void => {
  const messages = new Set(
    diagnostics.map(({ severity, code, message, span }) =>
      annotate(span, `${severity} [${code}] ${message}`, {
        sources,
        showSource,
      }),
    ),
  );
  for (const message of messages) console.error(message);
};

export const locate = (span: Span, source: string) => {
  const start = Math.max(0, Math.min(source.length, span.start));
  const before = source.slice(0, start);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineBreak = source.indexOf("\n", start);
  const text = source
    .slice(lineStart, lineBreak < 0 ? undefined : lineBreak)
    .replace(/\r$/, "");
  const line = before.split("\n").length;
  const column = start - lineStart + 1;
  const width = Math.max(
    1,
    Math.min(span.end - start, text.length - column + 1),
  );
  return { file: span.file, line, column, text, width };
};

const annotate = (
  span: Span,
  message: string,
  { sources, showSource }: { sources?: Sources; showSource: boolean },
): string => {
  // A separately supplied Wasm module controls its metadata. Only read
  // source locations originating from the compiler invoked in this run.
  const location = `${span.file}@${span.start} ${message}`;
  if (!showSource) return location;
  try {
    const { file, line, column, text, width } = locate(
      span,
      sources?.[span.file] ?? readFileSync(span.file, "utf8"),
    );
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
