import type { Definition, Span } from "@voyd-lang/sdk/analysis";
import type {
  Hover,
  Location,
  Range,
  TextEdit,
  WorkspaceEdit,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  covers,
  definitionFor,
  spanKey,
  toFilePath,
  toRange,
  type Cursor,
  type ProjectAnalysis,
} from "./project.js";

type Occurrence = { span: Span; definition: Definition; alias?: Span };
type Site = { span: Span; definition: Span; alias?: Span };

export function definitionsAtPosition(request: Cursor): Location[] {
  const cursor = readableCursor(request);
  const symbol = symbolAt(cursor);
  return symbol ? [location(cursor.analysis, symbol.definition.span)] : [];
}

/** Navigate a local to its nominal declaration. For an optional, the
 * useful declaration is the one providing members through ?. */
export function typeDefinitionsAtPosition(request: Cursor): Location[] {
  const cursor = readableCursor(request);
  const symbol = symbolAt(cursor);
  const definition = symbol?.definition;
  const span =
    definition?.typeDefinition ??
    (definition?.kind === "type" || definition?.kind === "trait"
      ? definition.span
      : undefined);
  return span ? [location(cursor.analysis, span)] : [];
}

export function hoverAtPosition(request: Cursor): Hover | null {
  const cursor = readableCursor(request);
  const symbol = symbolAt(cursor);
  if (!symbol) return null;
  const { definition, span } = symbol;
  const code = ["~~~voyd", definition.signature, "~~~"].join("\n");
  const doc = cursor.analysis.documents.get(span.file)!;
  return {
    range: toRange(doc, span),
    contents: {
      kind: "markdown",
      value: [code, definition.doc].filter(Boolean).join("\n\n"),
    },
  };
}

export function referencesAtPosition(
  cursor: Cursor & { includeDeclaration: boolean },
): Location[] {
  const symbol = symbolAt(cursor);
  if (!symbol) return [];
  const spans = occurrences(cursor.analysis, symbol.definition);
  return spans
    .filter(
      (span) => cursor.includeDeclaration || span !== symbol.definition.span,
    )
    .map((span) => location(cursor.analysis, span));
}

export function prepareRenameAtPosition(cursor: Cursor): Range | null {
  const symbol = renameTarget(cursor);
  return symbol ? location(cursor.analysis, symbol.span).range : null;
}

/** Only edit compiler-resolved occurrences with the original spelling.
 * An alias at an import site keeps its own name. Recheck the result before
 * offering the edit, including shorthand record fields and name collisions. */
export function renameAtPosition(
  cursor: Cursor & { newName: string },
): WorkspaceEdit | null {
  const symbol = renameTarget(cursor);
  const { analysis, newName } = cursor;
  if (!symbol || !isName(newName)) return null;
  const oldName = spelling(analysis, symbol.alias ?? symbol.definition.span)!;
  if (newName === oldName) return null;
  const aliases = new Map(
    analysis.references
      .filter((r) => r.alias)
      .map((r) => [spanKey(r.span), spanKey(r.alias!)]),
  );
  const group = symbol.alias && spanKey(symbol.alias);
  const declaration = symbol.definition.span;
  const spans = occurrences(analysis, symbol.definition);
  const changes: Record<string, TextEdit[]> = {};
  const updates = new Map<string, string>();
  const shifted = new Map<string, string>();
  const deltas = new Map<string, number>();
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const delta = deltas.get(span.file) ?? 0;
    const start = span.start + delta;
    const rename =
      spelling(analysis, span) === oldName &&
      aliases.get(spanKey(span)) === group;
    const length = rename ? newName.length : span.end - span.start;
    shifted.set(
      spanKey(span),
      spanKey({ file: span.file, start, end: start + length }),
    );
    if (!rename) continue;
    if (!analysis.isEditable(span.file)) return null;
    const { uri, range } = location(analysis, span);
    (changes[uri] ??= []).push({ range, newText: newName });
    deltas.set(span.file, delta + newName.length - oldName.length);
  }
  for (const [uri, edits] of Object.entries(changes)) {
    const file = toFilePath(uri);
    updates.set(
      file,
      TextDocument.applyEdits(analysis.documents.get(file)!, edits),
    );
  }
  const next = analysis.withSources(updates);
  if (next.diagnostics.some((item) => item.severity === "error")) return null;
  const target = next.byDeclaration.get(shifted.get(spanKey(declaration))!);
  if (!target) return null;
  const after = new Set(occurrences(next, target).map(spanKey));
  if (after.size !== spans.length) return null;
  return [...shifted.values()].every((key) => after.has(key))
    ? { changes }
    : null;
}

export const isName = (name: string) =>
  /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(name);

function renameTarget(cursor: Cursor): Occurrence | undefined {
  const symbol = symbolAt(cursor);
  if (!symbol) return;
  const { definition, span } = symbol;
  if (
    definition.span.generated ||
    !isName(definition.name) ||
    definition.name === "self" ||
    definition.kind === "module"
  )
    return;
  if (!cursor.analysis.isEditable(definition.span.file)) return;
  if (symbol.alias && !cursor.analysis.isEditable(symbol.alias.file)) return;
  if (
    spelling(cursor.analysis, span) !==
    spelling(cursor.analysis, symbol.alias ?? definition.span)
  )
    return;
  if (spelling(cursor.analysis, definition.span) !== definition.name) return;
  return symbol;
}

function spelling(analysis: ProjectAnalysis, span: Span) {
  return analysis.documents
    .get(span.file)
    ?.getText()
    .slice(span.start, span.end);
}

function location(analysis: ProjectAnalysis, span: Span): Location {
  const doc = analysis.documents.get(span.file)!;
  return { uri: doc.uri, range: toRange(doc, span) };
}

function symbolAt({ analysis, position, uri }: Cursor): Occurrence | undefined {
  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  if (!doc) return;
  const offset = doc.offsetAt(position);
  const site = sites(analysis, file).find(({ span }) =>
    covers(span, file, offset),
  );
  if (!site) return;
  const definition = definitionFor(analysis, site.definition);
  return definition && { span: site.span, definition, alias: site.alias };
}

// While a member name is missing the parser cannot return this file's tree.
// Blank only the dangling operator, preserving every offset and line break.
// References, renames, and diagnostics always use the original analysis.
const readable = new WeakMap<ProjectAnalysis, ProjectAnalysis>();

function readableCursor(cursor: Cursor): Cursor {
  const { analysis } = cursor;
  const error = analysis.diagnostics.find((item) => item.phase === "parse");
  if (!error) return cursor;
  const cached = readable.get(analysis);
  if (cached) return { ...cursor, analysis: cached };
  const { file, start, end } = error.span;
  const source = analysis.documents.get(file)?.getText();
  if (!source || !analysis.isEditable(file)) return cursor;
  const stop = /^(?:\?\.|::|\.)$/.test(source.slice(start, end)) ? end : start;
  const op = /(?<!\.)(\?\.|::|\.)(?=\s*$)/.exec(source.slice(0, stop));
  if (!op) return cursor;
  const masked =
    source.slice(0, op.index) +
    " ".repeat(op[0].length) +
    source.slice(op.index + op[0].length);
  const candidate = analysis.withSources(new Map([[file, masked]]));
  readable.set(analysis, candidate);
  return { ...cursor, analysis: candidate };
}

// A hover needs the touched file and its single target, even if a
// thousand other imports occur before the requested name.
const indexes = new WeakMap<ProjectAnalysis, Map<string, Site[]>>();

function sites(analysis: ProjectAnalysis, file: string) {
  let files = indexes.get(analysis);
  if (!files) indexes.set(analysis, (files = new Map()));
  const existing = files.get(file);
  if (existing) return existing;
  const items: Site[] = (analysis.modules[file]?.definitions ?? [])
    .filter((d) => !d.span.generated)
    .map(({ span }) => ({ span, definition: span }));
  for (const reference of analysis.references)
    if (reference.span.file === file) items.push(reference);
  // Prefer narrow name tokens over enclosing type and invocation spans.
  items.sort((a, b) => a.span.end - a.span.start - (b.span.end - b.span.start));
  files.set(file, items);
  return items;
}

function occurrences(
  analysis: ProjectAnalysis,
  definition: Definition,
): Span[] {
  const token = definition.span;
  const result = [token];
  for (const { span, definition: target } of analysis.references)
    if (
      target.file === token.file &&
      target.start === token.start &&
      target.end === token.end &&
      target.generated === token.generated &&
      analysis.documents.has(span.file)
    )
      result.push(span);
  return result;
}
