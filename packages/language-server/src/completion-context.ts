import { parse } from "@voyd-lang/compiler/analysis.js";
import { markupAt } from "./markup.js";
import { covers, toFilePath, type Cursor, type ProjectAnalysis } from "./project.js";

export type CompletionContext = {
  analysis: ProjectAnalysis;
  file: string;
  offset: number;
  receiver?: string;
  receiverOffset?: number;
  operator?: string;
  prefix: string;
  markup?: ReturnType<typeof markupAt>;
};

type Edit = { source: string; offset: number };
type Probe = Edit & { end: number; operator?: string; markup?: ReturnType<typeof markupAt> };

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
  const prefix = /(?<![\p{ID_Continue}_])[\p{ID_Continue}_]+$/u.exec(line)?.[0] ?? "";
  const head = line.slice(0, line.length - prefix.length);
  const operator = markup ? undefined : /(\?\.|::|\.)$/.exec(head)?.[0];
  const start = offset - prefix.length - (operator?.length ?? 0);
  const receiver = operator ? receiverBefore(source, start) : undefined;
  const context: CompletionContext = {
    analysis,
    file,
    offset: start,
    prefix,
    operator,
    markup,
    receiver: receiver?.name,
    receiverOffset: receiver?.offset,
  };
  const parseError =
    !analysis.modules[file] &&
    analysis.diagnostics.some((item) => item.phase === "parse" && item.span.file === file);
  const unresolved = needsLocalScope(context);
  if (!parseError && !unresolved && !/^ +$/.test(line)) return context;

  // Pick a parseable edit before doing semantic work. Incomplete HTML and a
  // partially typed handler clause may have several open delimiters at once.
  const end = offset + /^[\p{ID_Continue}_]*/u.exec(source.slice(offset))![0].length;
  let previous: CompletionContext | undefined;
  for (const edit of probes({ source, offset: start, end, operator, markup })) {
    try {
      parse({ file, source: edit.source });
    } catch (error) {
      if (error instanceof Error && "diagnostic" in error) continue;
      throw error;
    }
    const recovered = analysis.withSources(new Map([[file, edit.source]]));
    const candidate = { ...context, analysis: recovered, offset: edit.offset };
    if (!needsLocalScope(candidate)) return candidate;
    if (previous) return previous;
    previous = candidate;
  }
  return previous ?? context;
}

// A rejected overload checks a callback speculatively and discards its
// parameter bindings. Recheck the callback without the incomplete call.
function needsLocalScope({
  analysis,
  operator,
  receiver,
  receiverOffset,
  file,
  offset,
}: CompletionContext) {
  if (!receiver || operator === "::" || !analysis.diagnostics.length) return false;
  if (analysis.references.some((r) => r.span.file === file && r.span.start === receiverOffset))
    return false;
  return !analysis.definitions.some((d) => d.name === receiver && covers(d.scope, file, offset));
}

function* probes({ source, offset, end, operator, markup }: Probe): Generator<Edit> {
  const before = source.slice(0, offset);
  yield { source: before + (operator ? "" : "void") + source.slice(end), offset };
  if (operator === "::") {
    // A try expression cannot parse until it has an aligned clause. Selecting
    // its operation is unnecessary when enumerating the trait's method names.
    yield { source: before + "::__operation(tail): void", offset };
  }
  if (markup) yield { source: source.slice(0, markup.start) + "void", offset: markup.start };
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
      yield { source: source.slice(0, start + width) + "void", offset: start + width };
    }
    at = start - 1;
  }
}

function receiverBefore(source: string, start: number) {
  let end = start;
  if (source[end - 1] === ")") end = opening(source, end, "(");
  if (source[end - 1] === ">") end = opening(source, end, "<");
  const line = source.slice(source.lastIndexOf("\n", end - 1) + 1, end);
  const name = /(?<![\p{ID_Continue}_])[\p{ID_Start}_][\p{ID_Continue}_]*$/u.exec(line)?.[0];
  return name ? { name, offset: end - name.length } : undefined;
}

// Balanced lists allow a receiver such as Store<Optional<Item>>:: or make(f()).
function opening(source: string, end: number, open: "(" | "<") {
  const close = open === "(" ? ")" : ">";
  let depth = 1;
  for (let i = end - 2; i >= 0; i--) {
    if (source[i] === close && !(close === ">" && source[i - 1] === "-")) depth++;
    if (source[i] === open && --depth === 0) return i;
  }
  return end;
}
