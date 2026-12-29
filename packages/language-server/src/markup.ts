import { parse, type Span } from "@voyd-lang/sdk/analysis";
import {
  CompletionItemKind as Kind,
  type CompletionItem,
  type Range,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { declarationAt, sourceText } from "./declarations.js";
import { definitionFor, type ProjectAnalysis } from "./project.js";

type Markup = {
  start: number;
  prefix: string;
  range: Range;
  parent?: string;
  tag?: string;
  supplied?: Set<string>;
};

/** Let the language parser distinguish a partial attribute from an embedded
 * Voyd expression. The tag can span lines, with quotes and nested braces. */
export function markupAt(
  doc: TextDocument,
  offset: number,
): Markup | undefined {
  const source = doc.getText();
  const start = source.lastIndexOf("<", offset - 1);
  if (start < 0 || start >= offset) return;
  const fragment = source.slice(start + 1, offset);
  if (
    !fragment.startsWith("/") &&
    /[\p{ID_Continue}_)\]]$/u.test(source.slice(0, start))
  )
    return;
  if (fragment.includes(">") && !fragment.includes("{")) return;
  const prefix =
    /(?<![\p{ID_Continue}_:-])[\p{ID_Continue}_:-]+$/u.exec(fragment)?.[0] ??
    "";
  const remaining = /^[\p{ID_Continue}_:-]*/u.exec(source.slice(offset))![0];
  const range = {
    start: doc.positionAt(offset - prefix.length),
    end: doc.positionAt(offset + remaining.length),
  };
  if (prefix === fragment) return { start, prefix, range };
  if (fragment === "/" + prefix) {
    const parent = closingTag(doc, start);
    return parent ? { start, prefix, range, parent } : undefined;
  }
  const head = fragment.slice(0, fragment.length - prefix.length);
  if (
    !/^[\p{ID_Start}_][\p{ID_Continue}_:-]*\s/u.test(head) ||
    !/\s$/.test(head)
  )
    return;
  const probe = "fn probe() = <" + head + "/>";
  try {
    const decl = parse({ file: doc.uri, source: probe }).declarations[0];
    if (decl?.kind !== "fn" || decl.body?.kind !== "element") return;
    const supplied = new Set(
      decl.body.labels.map((label) => label.replaceAll("-", "_")),
    );
    return { start, prefix, range, tag: decl.body.name, supplied };
  } catch (error) {
    if (!(error instanceof Error && "diagnostic" in error)) throw error;
  }
}

export function markupCompletions(
  analysis: ProjectAnalysis,
  scope: Span | undefined,
  markup: Markup,
): CompletionItem[] {
  if (markup.parent) {
    return markup.parent.startsWith(markup.prefix)
      ? [
          {
            label: markup.parent,
            kind: Kind.Class,
            textEdit: { range: markup.range, newText: markup.parent },
          },
        ]
      : [];
  }
  const seen = new Set<string>();
  const result: CompletionItem[] = [];
  for (const item of analysis.markup) {
    if (item.scope !== scope) continue;
    const tag = item.name;
    const definition = definitionFor(analysis, item.definition);
    const fn = declarationAt(analysis, item.definition);
    if (!definition || fn?.kind !== "fn") continue;
    if (!markup.tag) {
      if (!tag.startsWith(markup.prefix) || seen.has(tag)) continue;
      seen.add(tag);
      result.push({
        label: tag,
        kind: Kind.Class,
        detail: definition.signature,
        documentation: definition.doc,
        textEdit: { range: markup.range, newText: tag },
      });
      continue;
    }
    if (markup.tag !== tag) continue;
    if (
      markup.supplied &&
      [...markup.supplied].some(
        (key) => !fn.params.some((param) => param.label === key),
      )
    )
      continue;
    for (const param of fn.params) {
      const label = param.label;
      if (!label || label === "children" || markup.supplied?.has(label))
        continue;
      const name = markup.prefix.includes("-")
        ? label.replaceAll("_", "-")
        : label;
      if (!name.startsWith(markup.prefix) || seen.has(name)) continue;
      seen.add(name);
      result.push({
        label: name,
        kind: Kind.Property,
        detail: sourceText(analysis, param.span),
        documentation: param.doc,
        textEdit: { range: markup.range, newText: name },
      });
    }
  }
  return result;
}

function closingTag(doc: TextDocument, start: number) {
  const source = doc.getText().slice(0, start);
  try {
    parse({ file: doc.uri, source });
  } catch (error) {
    if (!(error instanceof Error && "diagnostic" in error)) throw error;
    const { span } = error.diagnostic as { span: Span };
    // A missing closing tag is reported at its unmatched opening delimiter.
    return /^<([\p{ID_Start}_][\p{ID_Continue}_:-]*)/u.exec(
      source.slice(span.start),
    )?.[1];
  }
}
