import { styleText } from "node:util";
import { standardGrant } from "./policy.js";
import { UnhandledCapabilityError } from "@voyd-lang/sdk/js-host";
import { formatVoydStack } from "@voyd-lang/sdk";
import type { Analysis, Diagnostic, Span } from "@voyd-lang/sdk";

type Sources = Analysis["sources"];

/** Preserve the exact graph (including bundled sources) that emitted a failing instruction. */
export class InvocationFailure extends Error {
  constructor(
    cause: unknown,
    readonly sources: Sources | undefined,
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

export function checkCompilation<
  T extends {
    success: boolean;
    diagnostics: Diagnostic[];
    analysis: { sources?: Sources };
  },
>(result: T): asserts result is T & { success: true } {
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
    fallback,
    sources = failure instanceof InvocationFailure
      ? failure.sources
      : undefined,
    wasm = failure instanceof InvocationFailure ? failure.wasm : undefined,
    request = false,
  }: {
    debug?: boolean;
    fallback?: Span;
    sources?: Sources;
    wasm?: Uint8Array;
    request?: boolean;
  } = {},
): void => {
  const error = failure instanceof InvocationFailure ? failure.cause : failure;
  if (error instanceof CompilationFailure) {
    printDiagnostics(error.diagnostics, error.sources);
    return;
  }
  if (error instanceof Error && "diagnostic" in error) {
    printDiagnostics([error.diagnostic as Diagnostic], sources);
    return;
  }
  const span = runtimeSpan(error) ?? fallback;
  const message =
    debug && error instanceof Error
      ? wasm
        ? formatVoydStack(error, wasm)
        : (error.stack ?? String(error))
      : String(error);
  console.error(span ? annotate(span, message, { sources }) : message);
  if (error instanceof UnhandledCapabilityError) {
    console.error(describeDenial(error, request));
  }
};

function describeDenial(
  { operation, via, service }: UnhandledCapabilityError,
  request: boolean,
) {
  const scope = request ? "HTTP request" : "program";
  const lines = [`Scope       ${scope}`];
  const prefix = request ? "--request-grant" : "--grant";
  if (operation?.external) {
    lines.push("External    " + operation.id);
    if (operation.effects?.length)
      lines.push(
        "Requires    " + operation.effects.join(", "),
        "Approve these capabilities on this function in --grants.",
      );
    else if (/^[a-zA-Z0-9.][a-zA-Z0-9_@./:-]*$/.test(operation.id))
      lines.push(
        `To grant this function, use ${prefix} external:${operation.id}`,
      );
  } else if (operation) {
    lines.push(
      "Operation   " + operation.id,
      "Capability  " + operation.effect,
    );
    const grant = standardGrant(operation.id);
    if (grant?.directory)
      lines.push(
        request || via
          ? "Filesystem grants are only available directly to the program."
          : `To grant this operation, use ${prefix} ${grant.names[0]}:<relative-path>`,
      );
    else if (request && grant && !grant.request)
      lines.push(
        "HTTP requests cannot read process stdin or exit the program.",
      );
    else if (via && grant)
      lines.push(`Delegate ${grant.names[0]} only to ${via} in --grants.`);
    else if (grant)
      lines.push(`To grant this operation, use ${prefix} ${grant.names[0]}`);
    const provider = providerHint(operation.id, request);
    if (provider) lines.push(provider);
    else if (!grant)
      lines.push("This operation requires a host implementation.");
  } else if (service === "web_serve")
    lines.push("Use voyd serve to grant an HTTP listener.");
  return lines.join("\n");
}

export function providerHint(id: string, request: boolean) {
  if (id.startsWith("voyd.std.storage."))
    return "Choose a storage provider with --storage <file> at execution.";
  if (/^voyd\.auth\.(codes|totp|oidc|passkey)\./.test(id))
    return "Configure this adapter with --auth-adapters <file>.";
  if (!request) return;
  if (
    id.startsWith("voyd.web.authorization.") ||
    id.startsWith("voyd.web.protection.") ||
    id.startsWith("voyd.web.credentials.") ||
    id.startsWith("voyd.web.cookies.") ||
    id.startsWith("voyd.web.headers.") ||
    id === "voyd.web.redirect"
  )
    return "Configure request permissions with serve --web <file>.";
}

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
): void => {
  const messages = new Set(
    diagnostics.map(({ severity, code, message, span }) => {
      const color = severity === "warning" ? "yellow" : "red";
      const label = paint(color, `${severity} [${code}]`);
      return annotate(span, `${label} ${message}`, { sources, color });
    }),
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

const paint = (color: Parameters<typeof styleText>[0], text: string) =>
  styleText(color, text, { stream: process.stderr });

// A diagnostic may contain incomplete syntax. Match only tokens on the
// displayed line, after measuring the original source span.
function highlight(text: string) {
  return text.replace(
    /\/\/.*|"(?:\\.|[^"\\])*"?|'[^']*'?|[\p{L}_][\p{L}\p{N}_]*|\d[\w]*(?:\.\d[\w]*)?/gu,
    (token, offset: number) => {
      if (token.startsWith("//")) return paint("gray", token);
      if (token.startsWith('"')) return paint("green", token);
      if (/^(?:\d|true$|false$)/.test(token)) return paint("yellow", token);
      if (
        /^(?:fn|pub|priv|let|var|mod|use|as|obj|type|union|trait|impl|for|in|test|if|else|while|match|is|and|or|not|return|continue|break|try|with|finally|resume|tail|open|do)$/.test(
          token,
        )
      )
        return paint("magenta", token);
      if (/^(?:[A-Z]|(?:bool|void|never|[iuf](?:32|64))$)/.test(token))
        return paint("cyan", token);
      if (/^(?:self|super|src|std|pkg)$/.test(token))
        return paint("cyan", token);
      if (text[offset + token.length] === "(") return paint("blue", token);
      return token;
    },
  );
}

export const annotate = (
  span: Span,
  message: string,
  {
    sources,
    color = "red",
  }: { sources?: Sources; color?: "red" | "yellow" } = {},
): string => {
  // A separately supplied Wasm module controls its metadata. Only read
  // source locations originating from the compiler invoked in this run.
  const location = `${span.file}@${span.start} ${message}`;
  const source =
    sources && Object.hasOwn(sources, span.file)
      ? sources[span.file]
      : undefined;
  if (source === undefined) return location;
  const { file, line, column, text, width } = locate(span, source);
  const gutter = `${line} | `;
  const padding = text.slice(0, column - 1).replace(/[^\t]/gu, " ");
  return [
    `${file}:${line}:${column} ${message}`,
    paint("gray", gutter) + highlight(text),
    `${" ".repeat(gutter.length - 2)}${paint("gray", "|")} ${padding}${paint(color, "^".repeat(width))}`,
  ].join("\n");
};
