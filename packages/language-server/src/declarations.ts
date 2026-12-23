import type { Module, Span } from "@voyd-lang/compiler/analysis.js";
import { spanKey, type ProjectAnalysis } from "./project.js";

export type Declaration = Module["declarations"][number];

// Exports point at whole declarations. Definitions point at their tokens.
// Index both locations on demand, keeping the index with the parsed source.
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
    if (decl.kind === "use") return;
    if (decl.kind === "impl") {
      for (const method of decl.methods)
        index.set(spanKey(method.nameSpan ?? method.span), decl);
      return;
    }
    index.set(spanKey(decl.span), decl);
    if (decl.nameSpan) index.set(spanKey(decl.nameSpan), decl);
    if (decl.kind === "mod") decl.declarations.forEach(visit);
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
