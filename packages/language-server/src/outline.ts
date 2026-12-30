import type { Module, Span } from "@voyd-lang/sdk/analysis";
import { SymbolKind, type DocumentSymbol } from "vscode-languageserver/node";
import { type ProjectAnalysis, toFilePath, toRange } from "./project.js";

type Declaration = Module["declarations"][number];
type Name = { name: string; span: Span; nameSpan?: Span };

export function documentSymbols(
  analysis: ProjectAnalysis,
  uri: string,
): DocumentSymbol[] {
  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  const module = analysis.modules[file];
  if (!doc || !module) return [];
  const symbol = (
    item: Name,
    kind: SymbolKind,
    children?: DocumentSymbol[],
  ): DocumentSymbol => ({
    name: item.name,
    kind,
    range: toRange(doc, item.span),
    selectionRange: toRange(doc, item.nameSpan ?? item.span),
    children,
  });
  const field = (item: Name) => symbol(item, SymbolKind.Field);
  const method = (item: Name) => symbol(item, SymbolKind.Method);
  const outline = (decl: Declaration): DocumentSymbol[] => {
    switch (decl.kind) {
      case "requirement":
      case "variant":
        return [];
      case "mod":
        return [
          symbol(decl, SymbolKind.Module, decl.declarations.flatMap(outline)),
        ];
      case "test":
      case "fn":
        return [
          symbol(
            {
              ...decl,
              name:
                decl.kind === "test" ? 'test "' + decl.name + '"' : decl.name,
            },
            SymbolKind.Function,
          ),
        ];
      case "let":
        return [symbol(decl, SymbolKind.Constant)];
      case "attribute":
        return [symbol(decl, SymbolKind.Property, decl.params.map(field))];
      case "derive":
        return [symbol(decl, SymbolKind.Function)];
      case "trait":
        return [
          symbol(decl, SymbolKind.Interface, decl.declarations.map(method)),
        ];
      case "impl": {
        const name = doc.getText(toRange(doc, decl.span)).split(/\r?\n/)[0]!;
        return [
          symbol(
            { ...decl, name },
            SymbolKind.Namespace,
            decl.declarations.map(method),
          ),
        ];
      }
      case "type":
        return [symbol(decl, SymbolKind.TypeParameter)];
      case "obj":
        return [symbol(decl, SymbolKind.Struct, decl.params.map(field))];
      case "union":
        return [
          symbol(
            decl,
            SymbolKind.Enum,
            decl.declarations.map((variant) =>
              symbol(variant, SymbolKind.EnumMember, variant.params.map(field)),
            ),
          ),
        ];
    }
  };
  return module.declarations.flatMap(outline);
}
