import {
  CodeActionKind,
  TextEdit,
  type CodeAction,
  type CodeActionParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { autoImportActions } from "./imports.js";
import { covers, toFilePath, type ProjectAnalysis } from "./project.js";

export function codeActions(
  analysis: ProjectAnalysis,
  { textDocument: { uri }, range, context }: CodeActionParams,
): CodeAction[] {
  const allows = (kind: CodeActionKind) =>
    !context.only ||
    context.only.some(
      (only) => !only || kind === only || kind.startsWith(only + "."),
    );
  const fixes = allows(CodeActionKind.QuickFix);
  const rewrite = allows(CodeActionKind.RefactorRewrite);
  const actions = fixes
    ? autoImportActions({
        analysis,
        documentUri: uri,
        diagnostics: context.diagnostics,
      })
    : [];
  if (!rewrite && !fixes) return actions;

  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  if (!doc || !analysis.isEditable(file)) return actions;
  const start = doc.offsetAt(range.start);
  const end = doc.offsetAt(range.end);
  const row = analysis.inferredEffects.find(
    ({ span }) => covers(span, file, start) && end <= span.end,
  );
  if (!row) return actions;

  // Missing export annotations are diagnosed on the function name.
  const diagnostic =
    fixes &&
    context.diagnostics.find(
      (item) =>
        item.source === "voyd" &&
        item.code === "effect" &&
        doc.offsetAt(item.range.start) >= row.span.start &&
        doc.offsetAt(item.range.end) <= row.offset,
    );
  if (!diagnostic && !rewrite) return actions;
  const edit = TextEdit.insert(
    doc.positionAt(row.offset),
    ": (" + row.effects.join(", ") + ")",
  );
  // A written row is a promise at every call, even when the caller
  // overrides an effectful default. Keep a clean project error-free.
  if (
    row.effects.length &&
    !analysis.diagnostics.some((d) => d.severity === "error") &&
    !validEdit(analysis, doc, edit)
  )
    return actions;
  actions.push({
    title: "Make inferred effects explicit",
    kind: diagnostic ? CodeActionKind.QuickFix : CodeActionKind.RefactorRewrite,
    diagnostics: diagnostic ? [diagnostic] : undefined,
    edit: { changes: { [uri]: [edit] } },
  });
  return actions;
}

// VS Code asks again as the cursor moves within the same function.
const checked = new WeakMap<ProjectAnalysis, Map<string, boolean>>();

function validEdit(
  analysis: ProjectAnalysis,
  doc: TextDocument,
  edit: TextEdit,
) {
  let cache = checked.get(analysis);
  if (!cache) checked.set(analysis, (cache = new Map()));
  const key = doc.uri + ":" + doc.offsetAt(edit.range.start);
  const prior = cache.get(key);
  if (prior !== undefined) return prior;
  const source = TextDocument.applyEdits(doc, [edit]);
  const next = analysis.withSources(new Map([[toFilePath(doc.uri), source]]));
  const valid = !next.diagnostics.some((d) => d.severity === "error");
  cache.set(key, valid);
  return valid;
}
