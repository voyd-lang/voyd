import type { Module, Span } from "@voyd-lang/sdk/analysis";
import { covers, spanKey, type ProjectAnalysis } from "./project.js";

export type Declaration = Module["declarations"][number];

// A method's implementation carries its resolved target declaration.
// Keep the lookup index with the immutable declaration outline.
const declarations = new WeakMap<Module, Map<string, Declaration>>();

export function declarationAt(
  analysis: ProjectAnalysis,
  span: Span,
): Declaration | undefined {
  const ast = analysis.modules[span.file];
  if (!ast) return;
  const saved = declarations.get(ast);
  if (saved) return saved.get(spanKey(span));
  const index = new Map<string, Declaration>();
  const visit = (decl: Declaration) => {
    if (decl.kind === "impl") {
      for (const method of decl.declarations)
        index.set(spanKey(method.nameSpan ?? method.span), decl);
      return;
    }
    index.set(spanKey(decl.span), decl);
    if (decl.nameSpan) index.set(spanKey(decl.nameSpan), decl);
    decl.declarations.forEach(visit);
  };
  ast.declarations.forEach(visit);
  declarations.set(ast, index);
  return index.get(spanKey(span));
}

export function sourceText(analysis: ProjectAnalysis, span: Span) {
  return analysis.documents
    .get(span.file)
    ?.getText()
    .slice(span.start, span.end);
}

// Inline modules share a file, but each has its own private members.
export function moduleScope(
  module: Pick<Module, "span" | "declarations"> | undefined,
  file: string,
  offset: number,
): Span | undefined {
  if (!module) return;
  for (const decl of module.declarations)
    if (decl.kind === "mod" && covers(decl.span, file, offset))
      return moduleScope(decl, file, offset);
  return module.span;
}
