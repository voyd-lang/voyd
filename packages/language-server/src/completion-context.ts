import { parse, type Diagnostic } from "@voyd-lang/sdk/analysis";
import { markupAt } from "./markup.js";
import { toFilePath, type Cursor, type ProjectAnalysis } from "./project.js";

export type CompletionContext = {
  analysis: ProjectAnalysis;
  file: string;
  offset: number;
  receiver?: string;
  receiverOffset?: number;
  operator?: string;
  prefix: string;
  deriving?: boolean;
  autoImport: boolean;
  markup?: ReturnType<typeof markupAt>;
};

type Edit = { source: string; offset: number };
type Probe = Edit & {
  end: number;
  operator?: string;
  markup?: ReturnType<typeof markupAt>;
};

export function completionContext({
  analysis,
  uri,
  position,
}: Cursor): CompletionContext | undefined {
  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  if (!doc) return;
  const source = doc.getText();
  const offset = doc.offsetAt(position);
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  const line = source.slice(lineStart, offset);
  if (line.trimStart().startsWith("//")) return;
  const markup = markupAt(doc, offset);
  const prefix =
    /(?<![\p{ID_Continue}_])[\p{ID_Continue}_]+$/u.exec(line)?.[0] ?? "";
  const head = line.slice(0, line.length - prefix.length);
  const operator = markup ? undefined : /(\?\.|::|\.)$/.exec(head)?.[0];
  const start = offset - prefix.length - (operator?.length ?? 0);
  const receiver =
    operator === "::" ? receiverBefore(source, start) : undefined;
  const context: CompletionContext = {
    analysis,
    file,
    offset: start,
    autoImport: !operator && !!prefix && canAutoImport(source, start, head),
    prefix,
    operator,
    markup,
    receiver: receiver?.name,
    receiverOffset: receiver?.offset,
  };
  if (/^\s*@derive\([^)]*$/.test(head)) {
    // Mask an unfinished attribute while resolving real imports and aliases.
    const lineEnd = source.indexOf("\n", offset);
    const end = lineEnd < 0 ? source.length : lineEnd;
    const masked =
      source.slice(0, lineStart) +
      " ".repeat(end - lineStart) +
      source.slice(end);
    return {
      ...context,
      deriving: true,
      analysis: analysis.withSources(new Map([[file, masked]])),
    };
  }
  const parseError =
    !analysis.modules[file] &&
    analysis.diagnostics.some(
      (item) => item.phase === "parse" && item.span.file === file,
    );
  const memberAt =
    operator === "." || operator === "?."
      ? { file, start: start + operator.length }
      : undefined;
  if (!parseError && !/^ +$/.test(line))
    return memberAt
      ? { ...context, analysis: analysis.withSources(new Map(), memberAt) }
      : context;

  // Pick a parseable edit before doing semantic work. Incomplete HTML and a
  // partially typed handler clause may have several open delimiters at once.
  const end =
    offset + /^[\p{ID_Continue}_]*/u.exec(source.slice(offset))![0].length;
  for (const edit of probes({ source, offset: start, end, operator, markup })) {
    const text = parseable(file, edit.source);
    if (!text) continue;
    const recovered = analysis.withSources(new Map([[file, text]]), memberAt);
    if (!memberAt || recovered.members)
      return { ...context, analysis: recovered, offset: edit.offset };
  }
  return context;
}

// Inspect the actual text before the word. Parser recovery may have
// replaced the unfinished line or moved the query to an enclosing block.
function canAutoImport(source: string, start: number, line: string) {
  const before = source.slice(0, start);
  if (!line || /^\s*(?:pub\s+)?use\s/.test(line)) return false;
  const open = before.lastIndexOf("{");
  if (open > before.lastIndexOf("}") && /::\s*$/.test(before.slice(0, open)))
    return false;
  const code = line.replace(/"(?:\\.|[^"\\])*"/g, "");
  return (
    !code.includes("//") && (!code.includes('"') || /\$\{[^}]*$/.test(code))
  );
}

// Follow the real grammar through open lists, embedded expressions and
// nested markup. Bound reparsing on badly malformed or deeply nested input.
function parseable(file: string, source: string) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      parse({ file, source });
      return source;
    } catch (error) {
      if (!(error instanceof Error && "diagnostic" in error)) throw error;
      const { expectedEnd, span } = error.diagnostic as Diagnostic;
      if (expectedEnd) {
        source += expectedEnd;
        continue;
      }
      // A signature still needs a body after closing the type arguments.
      const header = source.slice(0, span.start).trimEnd();
      if (!/(?:^|\n) *(?:pub )?fn [^\n=]+$/.test(header)) return;
      source = header + " = void" + source.slice(header.length);
    }
  }
}

function* probes({
  source,
  offset,
  end,
  operator,
  markup,
}: Probe): Generator<Edit> {
  const before = source.slice(0, offset);
  if (operator === "." || operator === "?.") {
    // A real member node preserves the receiver even when a projection is
    // nested in an argument, or ends in a call, subscript or parenthesis.
    const access = before + operator + "_";
    yield { source: access + source.slice(end), offset };
    if (end < source.length) yield { source: access, offset };
    return;
  }
  yield {
    source: before + (operator ? "" : "void") + source.slice(end),
    offset,
  };
  if (operator === "::") {
    // A try expression cannot parse until it has an aligned clause. Selecting
    // its operation is unnecessary when enumerating the trait's method names.
    yield { source: before + "::__operation(tail): void", offset };
  }
  if (markup)
    yield {
      source: source.slice(0, markup.start) + "void",
      offset: markup.start,
    };
  // Keep preceding statements and pattern bindings by replacing just the
  // unfinished expression. Walk out through successively smaller indents.
  let indent = Infinity;
  let at = offset;
  while (at > 0) {
    const start = source.lastIndexOf("\n", at - 1) + 1;
    const line = source.slice(start, at);
    const width = line.length - line.trimStart().length;
    if (width < indent && width < line.length) {
      indent = width;
      const expression = /(?:[:=]\s*)(?=<[\p{ID_Start}_])/u.exec(line);
      if (expression) {
        const pos = start + expression.index + expression[0].length;
        yield { source: source.slice(0, pos) + "void", offset: pos };
      }
      if (!width) break;
      yield {
        source: source.slice(0, start + width) + "void",
        offset: start + width,
      };
    }
    at = start - 1;
  }
}

function receiverBefore(source: string, start: number) {
  let end = start;
  if (source[end - 1] === ">") end = opening(source, end);
  const line = source.slice(source.lastIndexOf("\n", end - 1) + 1, end);
  const name =
    /(?<![\p{ID_Continue}_])[\p{ID_Start}_][\p{ID_Continue}_]*$/u.exec(
      line,
    )?.[0];
  return name ? { name, offset: end - name.length } : undefined;
}

// A namespace can have nested type arguments, as in Store<Optional<Item>>::.
function opening(source: string, end: number) {
  let depth = 1;
  for (let i = end - 2; i >= 0; i--) {
    if (source[i] === ">" && source[i - 1] !== "-") depth++;
    if (source[i] === "<" && --depth === 0) return i;
  }
  return end;
}
